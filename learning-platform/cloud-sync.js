/* ============================================================
 * cloud-sync.js —— 五年级速成宝典 · 腾讯云开发 CloudBase 云同步适配器
 * ------------------------------------------------------------
 * 设计要点：
 *   1) 本地优先：所有数据仍以 localStorage 为准，断网/未登录照常做题；
 *   2) 无外部 SDK 依赖：直接调用 CloudBase HTTP API（PostgreSQL RESTful / PostgREST + 用户名密码登录），
 *      默认已内置环境 ID，无需学生手填，不引入额外 CDN 脚本；
 *   3) 自动同步：拦截 localStorage 写入 → 防抖上传；页面打开/登录成功 →
 *      拉取云端并与本地按时间戳合并，避免多设备或清缓存后丢失进度；
 *   4) 安全：前端只使用登录换取的 access_token（2 小时有效，失效后提示重登），
 *      绝不接触腾讯云 SecretId/SecretKey；表已开启 RLS，行级策略 owner = auth.uid()，仅本人可读写。
 * 暴露 window.PlatformCloud，供调试与手动调用。
 * ============================================================ */
(function (global) {
  'use strict';

  const DB_KEY = 'lp_longgao_platform_v2';
  const CFG_KEY = 'lp_cloud_config';
  const SESSION_KEY = 'lp_cloud_session';
  const RELOAD_FLAG = 'lp_cloud_did_reload';
  const SUBJECTS = ['chinese', 'math', 'english', 'science'];
  // 云端表 learning_state 的 subject 列有 CHECK 约束 learning_state_subject_chk，
  // 只允许 chinese/math/english，直接写 science 行会整批失败。
  // 因此云端固定只写这 3 行，把 science 打包进 chinese 行的 state_json.__extra 字段，读取时解包。
  const DB_SUBJECTS = ['chinese', 'math', 'english'];
  const EXTRA_FIELD = '__extra';
  // 期末冲刺（模拟卷成绩/错题/7天打卡）不属于四科进度表，同样打包进 chinese 行的 __extra.final，
  // 这样不改动数据库 CHECK 约束，就能和平台错题一起云同步。
  const FINAL_FIELD = 'final';

  const DEFAULT_CONFIG = {
    env: 'wonderful-planarian-d4b4568c9394', // CloudBase 环境 ID（体验版，ap-shanghai）
    table: 'learning_state'                  // PostgreSQL 表名：owner / subject / state_json / updated_at，每科一条
  };
  // 免费体验版只允许已加白名单的 CloudBase 托管域名直连网关；
  // 个人站域名（github.io）受 CORS 限制，需跳转到该云同步版入口使用云同步。
  const CLOUD_HOST = DEFAULT_CONFIG.env + '-1341934034.tcloudbaseapp.com';
  const CLOUD_URL = 'https://' + CLOUD_HOST + '/learning-platform/';
  function onCloudHost() { return location.hostname === CLOUD_HOST; }

  // 中文名别名：腾讯云开发用户名只允许 字母/数字/_ . -（不支持中文），
  // 所以给两个学生账号设了「中文显示名 + 英文登录名」，这里做一层映射，登录框可直接填中文名。
  const ALIAS_KEY = 'lp_user_alias';
  const DEFAULT_ALIAS = {
    '文枫': 'wenfeng',
    '豆豆': 'doudou'
  };
  function aliasMap() {
    const out = {};
    Object.keys(DEFAULT_ALIAS).forEach(function (k) { out[k] = DEFAULT_ALIAS[k]; });
    const saved = readJSON(ALIAS_KEY, {});
    if (saved && typeof saved === 'object') {
      Object.keys(saved).forEach(function (k) { if (saved[k]) out[k] = saved[k]; });
    }
    return out;
  }
  function resolveLoginName(name) {
    const k = String(name || '').trim();
    const am = aliasMap();
    return am[k] || k;
  }
  // 从 access_token 里取昵称（中文显示名），取不到就回退到登录名
  function jwtNickname(token) {
    try {
      const seg = String(token || '').split('.')[1] || '';
      if (!seg) return '';
      const b64 = seg.replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64 + '==='.slice((b64.length + 3) % 4);
      const bin = atob(pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const payload = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      return String(payload.name || (payload.user_metadata && payload.user_metadata.full_name) || '').trim();
    } catch (e) { return ''; }
  }

  const state = {
    config: readJSON(CFG_KEY, DEFAULT_CONFIG),
    session: readJSON(SESSION_KEY, null),
    status: 'idle',      // idle | syncing | synced | offline | error
    lastSyncAt: null,
    lastMessage: '',
    pendingTimer: null,
    busy: false,
    dirty: false
  };

  function readJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch (e) { return fallback; }
  }
  function writeJSON(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); return true; }
    catch (e) { return false; }
  }
  function isConfigured() { return !!(state.config && state.config.env); }
  function isLoggedIn() {
    return !!(state.session && state.session.access_token && state.session.uid);
  }
  function gateway() {
    return 'https://' + state.config.env.trim() + '.api.tcloudbasegateway.com';
  }
  function tableBase() {
    return gateway() + '/v1/rdb/rest/' + encodeURIComponent(state.config.table || DEFAULT_CONFIG.table);
  }
  function authHeaders() {
    return {
      'Authorization': (state.session.token_type || 'Bearer') + ' ' + state.session.access_token,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };
  }

  // ---------- EJSON 反序列化（CloudBase 响应强制 Strict EJSON） ----------
  function fromEJSON(v) {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(fromEJSON);
    const keys = Object.keys(v);
    if (keys.length === 1) {
      const k = keys[0];
      if (k === '$numberInt' || k === '$numberLong' || k === '$numberDouble') return Number(v[k]);
      if (k === '$oid') return String(v[k]);
      if (k === '$date') {
        const d = v[k];
        return typeof d === 'object' && d.$numberLong ? Number(d.$numberLong) : (typeof d === 'string' ? Date.parse(d) : d);
      }
      if (k === '$boolean') return !!v[k];
    }
    const out = {};
    keys.forEach(function (k) { out[k] = fromEJSON(v[k]); });
    return out;
  }

  // ---------- CloudBase HTTP API 请求 ----------
  function request(method, url, body, withAuth, prefer) {
    if (!isConfigured()) return Promise.reject(new Error('尚未配置 CloudBase 环境 ID'));
    const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    if (prefer) headers['Prefer'] = prefer;
    if (withAuth) {
      if (!isLoggedIn()) return Promise.reject(new Error('尚未登录'));
      Object.assign(headers, authHeaders());
    }
    const opt = { method: method, headers: headers };
    if (body !== undefined) opt.body = JSON.stringify(body);
    return fetch(url, opt).then(function (res) {
      return res.text().then(function (text) {
        let data = {};
        try { data = text ? JSON.parse(text) : {}; }
        catch (e) { data = { message: text }; }
        if (!res.ok) {
          const err = new Error(data.error_description || data.message || data.code || ('HTTP ' + res.status));
          err.status = res.status;
          err.code = data.code;
          err.detail = data;
          throw err;
        }
        return fromEJSON(data);
      });
    });
  }

  function login(username, password) {
    // CloudBase 用户名密码登录：POST /auth/v1/signin（支持直接填中文名，自动映射到登录名）
    const realName = resolveLoginName(username);
    return request('POST', gateway() + '/auth/v1/signin', {
      username: realName, password: password
    }, false).then(function (u) {
      if (!u.access_token) throw new Error('登录响应缺少 access_token');
      state.session = {
        username: realName,
        displayName: jwtNickname(u.access_token) || realName,
        uid: u.sub || realName,
        token_type: u.token_type || 'Bearer',
        access_token: u.access_token,
        refresh_token: u.refresh_token || null
      };
      writeJSON(SESSION_KEY, state.session);
      return state.session;
    });
  }
  function logout() {
    state.session = null;
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
    setStatus('idle', '已退出登录，数据仍保存在本机');
    return Promise.resolve();
  }

  // ---------- 学生自助：修改用户名 / 修改密码 ----------
  function changeUsername(newName) {
    return request('POST', gateway() + '/auth/v1/user/basic/edit', { username: newName }, true)
      .then(function () {
        const oldName = state.session.username;
        // 若有中文别名指向旧登录名，同步把别名指向新名，避免「文枫」这类中文名登录失效
        const am = aliasMap();
        const saved = readJSON(ALIAS_KEY, {}) || {};
        let changed = false;
        Object.keys(am).forEach(function (cn) {
          if (String(am[cn]).toLowerCase() === String(oldName).toLowerCase()) { saved[cn] = newName; changed = true; }
        });
        if (changed) writeJSON(ALIAS_KEY, saved);
        state.session.username = newName;
        writeJSON(SESSION_KEY, state.session);
        return true;
      });
  }
  function changePassword(oldPwd, newPwd) {
    // CloudBase 要求 sudo 二次校验：先 POST /auth/v1/user/sudo 用旧密码换 sudo_token，
    // 再 PATCH /auth/v1/user/password 提交新密码。全程只需要旧密码，无需短信/邮箱验证码。
    return request('POST', gateway() + '/auth/v1/user/sudo', { password: oldPwd }, true)
      .catch(function (err) {
        if (err && (err.status === 400 || err.status === 401)) throw new Error('当前密码不正确');
        throw err;
      })
      .then(function (r) {
        if (!r || !r.sudo_token) throw new Error('旧密码验证失败');
        return request('PATCH', gateway() + '/auth/v1/user/password', {
          sudo_token: r.sudo_token,
          new_password: newPwd,
          confirm_password: newPwd
        }, true);
      });
  }

  // ---------- AI 讲解（云函数 explainWrong → CloudBase AI 网关） ----------
  // 前端只调用自己的云函数，模型密钥由平台托管，页面里拿不到任何 Key。
  const FN_EXPLAIN = 'explainWrong';
  const AI_CACHE_KEY = 'lp_ai_cache_v1';
  const SUBJECT_CN = { chinese: '语文', math: '数学', english: '英语', science: '科学' };
  let aiLastPayload = null;
  let aiBusySeq = 0;

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function aiCacheRead(key) {
    const cache = readJSON(AI_CACHE_KEY, {}) || {};
    const hit = cache[key];
    if (hit && hit.v && Date.now() - hit.at < 7 * 86400000) return hit.v;
    return '';
  }
  function aiCacheWrite(key, val) {
    try {
      const cache = readJSON(AI_CACHE_KEY, {}) || {};
      cache[key] = { v: val, at: Date.now() };
      const keys = Object.keys(cache);
      if (keys.length > 40) {
        keys.sort(function (a, b) { return cache[a].at - cache[b].at; }).slice(0, keys.length - 40).forEach(function (k) { delete cache[k]; });
      }
      writeJSON(AI_CACHE_KEY, cache);
    } catch (e) {}
  }
  function aiFriendlyError(err) {
    const raw = String((err && err.message) || err || '');
    // callExplain 把网关层 401/403（学生登录态失效）统一标记为 AUTH: 前缀，须最先识别
    if (/^AUTH:/.test(raw)) return '登录状态已失效，请点右下角「☁️」重新登录学生账号后再用 AI 讲解。';
    // 云函数返回体里的 401「令牌已过期或验证不正确」是第三方模型 Key 的问题，不是学生没登录
    if (/令牌已过期|验证不正确|API.?KEY|第三方模型|401|未授权/i.test(raw)) {
      return 'AI 讲解暂不可用：模型密钥验证失败（401），请管理员在云开发控制台 →「第三方模型」重新填写正确的 API Key，保存后约 5 分钟生效。其他功能不受影响。';
    }
    if (/未登录|access token/i.test(raw)) return '请先登录学生账号，登录后就能用 AI 讲解。';
    if (/DISABLED|403|AI_MODEL_NOT_SUPPORTED|模型未开启套餐抵扣/i.test(raw)) {
      return 'AI 讲解暂未开通：当前云开发环境还没有开启大模型抵扣（返回 403）。管理员在云开发控制台 → AI+ 里开启模型后即可使用，其他功能不受影响。';
    }
    if (/Failed to fetch|NetworkError|timeout|超时/i.test(raw)) return '网络不稳定，AI 老师暂时没回应，请稍后再试。';
    return 'AI 讲解失败：' + raw.replace(/^[A-Z_]+:/, '').slice(0, 140);
  }
  function callExplain(payload) {
    return request('POST', gateway() + '/v1/functions/' + FN_EXPLAIN, payload, true).then(function (res) {
      if (res && res.ok && res.explanation) return res.explanation;
      const msg = (res && (res.code ? res.code + ':' : '') + (res.error || '')) || 'AI 未返回内容';
      throw new Error(msg);
    }, function (err) {
      if (err && (err.status === 401 || err.status === 403)) throw new Error('AUTH:' + (err.message || err.status));
      throw err;
    });
  }

  function aiModal() { return document.getElementById('lpAiMask'); }
  // ---------- 语音朗读：原生 speechSynthesis 优先，无声时自动切云端 Edge TTS 兜底 ----------
  let aiSpeechOn = false;
  let aiSpeechSeq = 0;
  let aiAudioEl = null;
  const aiUtterances = []; // 全局持有引用，防止部分浏览器提前回收导致无声
  const aiAudioCache = {}; // 文本 → { audio, mime }，避免同一讲解重复生成
  function aiVoiceList() {
    try { return (window.speechSynthesis && window.speechSynthesis.getVoices()) || []; }
    catch (e) { return []; }
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try { window.speechSynthesis.onvoiceschanged = aiVoiceList; } catch (e) {}
  }
  function aiStopAudio() {
    if (aiAudioEl) {
      try { aiAudioEl.onended = null; aiAudioEl.onerror = null; aiAudioEl.pause(); aiAudioEl.src = ''; } catch (e) {}
      aiAudioEl = null;
    }
  }
  function aiStopSpeak() {
    aiSpeechSeq++;
    aiSpeechOn = false;
    aiUtterances.length = 0;
    aiStopAudio();
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
    const b = document.getElementById('lpAiSpeak');
    if (b) { b.textContent = '🔊 语音朗读'; b.classList.remove('speaking'); b.title = ''; }
  }
  // 云端兜底：调云函数 tts 模式（edge-tts 生成 mp3 base64，密钥不出云端）
  function callSpeak(text) {
    return request('POST', gateway() + '/v1/functions/' + FN_EXPLAIN, { mode: 'tts', text: String(text || '').slice(0, 1000) }, true)
      .then(function (res) {
        if (res && res.ok && res.audio) return res;
        const msg = (res && (res.code ? res.code + ':' : '') + (res.error || '')) || '语音生成失败';
        throw new Error(msg);
      });
  }
  function aiBase64ToBlobUrl(b64, mime) {
    try {
      const bin = atob(b64);
      const len = bin.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/mpeg' }));
    } catch (e) { return 'data:' + (mime || 'audio/mpeg') + ';base64,' + b64; }
  }
  function aiSpeakCloud(text, btn, mySeq) {
    function play(item) {
      if (mySeq !== aiSpeechSeq || !aiSpeechOn) return;
      aiStopAudio();
      let a;
      try {
        if (!item.url) item.url = aiBase64ToBlobUrl(item.audio, item.mime);
        a = new Audio(item.url);
      }
      catch (e) { aiStopSpeak(); if (btn) btn.textContent = '🔇 语音播放失败'; return; }
      aiAudioEl = a;
      a.onended = function () { if (mySeq === aiSpeechSeq) aiStopSpeak(); };
      a.onerror = function () {
        if (mySeq !== aiSpeechSeq) return;
        aiStopSpeak();
        if (btn) { btn.textContent = '🔇 语音播放失败'; btn.title = '请检查网络后重试'; }
      };
      const p = a.play();
      if (p && p.then) {
        p.then(function () {
          if (btn && mySeq === aiSpeechSeq) btn.textContent = '⏹ 停止朗读';
        }).catch(function () {
          if (mySeq !== aiSpeechSeq) return;
          aiStopSpeak();
          if (btn) { btn.textContent = '🔇 点我再试一次朗读'; btn.title = '浏览器拦截了自动播放，请再点一次按钮'; }
        });
      }
    }
    const cached = aiAudioCache[text];
    if (cached) { play(cached); return; }
    if (btn) btn.textContent = '⏳ 正在准备语音…';
    callSpeak(text).then(function (res) {
      if (mySeq !== aiSpeechSeq || !aiSpeechOn) return;
      const item = { audio: res.audio, mime: res.mime };
      aiAudioCache[text] = item;
      play(item);
    }).catch(function (err) {
      if (mySeq !== aiSpeechSeq) return;
      aiStopSpeak();
      if (btn) {
        btn.textContent = '🔇 语音暂不可用';
        btn.title = '朗读失败：' + String((err && err.message) || err).slice(0, 80);
      }
    });
  }
  function aiSpeak(text, btn) {
    if (aiSpeechOn) { aiStopSpeak(); return; }
    const synth = window.speechSynthesis;
    const canNative = !!(synth && typeof SpeechSynthesisUtterance !== 'undefined');
    // 去掉 emoji 与 Markdown 标记，按句切分逐句朗读（长文本一次朗读易被截断/超时）
    const clean = String(text || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/[*`#_>]+/g, '')
      .replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const parts = clean.match(/[^。！？；.!?;：:\n]+[。！？；.!?;：:\n]?/g) || [clean];
    if (!parts.length) return;
    aiStopSpeak(); // 先清遗留队列，规避 Chrome 语音队列卡顿
    const mySeq = aiSpeechSeq;
    aiSpeechOn = true;
    if (btn) { btn.classList.add('speaking'); btn.title = ''; }

    if (!canNative) { // 不支持原生朗读 → 直接云端
      if (btn) btn.textContent = '⏳ 正在准备语音…';
      aiSpeakCloud(text, btn, mySeq);
      return;
    }

    if (btn) btn.textContent = '⏹ 停止朗读';
    // 语音列表异步加载：首次为空时先预热一次空朗读，触发引擎就绪
    const vs = aiVoiceList();
    if (!vs.length) {
      try { synth.speak(new SpeechSynthesisUtterance('')); } catch (e) {}
    }
    const voice = vs.find(function (v) { return /zh[-_]?CN/i.test(v.lang); })
      || vs.find(function (v) { return /^zh/i.test(v.lang); }) || null;
    let idx = 0;
    let started = false;
    let diag = null;
    function cancelNative() {
      try { synth.cancel(); } catch (e) {}
      aiUtterances.length = 0;
    }
    function fallbackCloud() { // 原生没出声 → 自动切云端，不打扰用户
      if (mySeq !== aiSpeechSeq || !aiSpeechOn) return;
      clearTimeout(diag);
      cancelNative();
      if (btn) btn.textContent = '⏳ 正在准备语音…';
      aiSpeakCloud(text, btn, mySeq);
    }
    // 2 秒内没有任何一句开始朗读 → 判为设备无中文语音/被拦截，自动走云端
    diag = setTimeout(function () {
      if (mySeq !== aiSpeechSeq || !aiSpeechOn || started) return;
      fallbackCloud();
    }, 2000);
    function next() {
      if (mySeq !== aiSpeechSeq || !aiSpeechOn) return;
      if (idx >= parts.length) { clearTimeout(diag); aiStopSpeak(); return; }
      const u = new SpeechSynthesisUtterance(parts[idx++]);
      u.lang = 'zh-CN';
      if (voice) u.voice = voice;
      u.rate = 0.92;
      u.pitch = 1;
      u.volume = 1;
      u.onstart = function () { started = true; clearTimeout(diag); };
      u.onend = next;
      u.onerror = function () { fallbackCloud(); };
      aiUtterances.push(u);
      try { synth.speak(u); } catch (e) { fallbackCloud(); }
    }
    next();
  }
  function closeAi() {
    aiStopSpeak();
    const m = aiModal();
    if (m) m.classList.remove('show');
    aiBusySeq++;
  }
  function aiRenderText(text) {
    const body = document.getElementById('lpAiBody');
    // 原生朗读不可用时云端会兜底，按钮始终显示
    body.innerHTML = '<div class="lpAiText">' + escHtml(text) + '</div>'
      + '<div class="lpAiSpeakRow"><button type="button" id="lpAiSpeak" class="lpAiSpeakBtn">🔊 语音朗读</button></div>'
      + '<div class="lpAiFoot">以上由 AI 生成，仅供学习参考，以老师讲解为准。</div>';
    const sb = document.getElementById('lpAiSpeak');
    if (sb) sb.onclick = function () { aiSpeak(text, sb); };
    const retry = document.getElementById('lpAiRetry');
    if (retry) retry.style.display = 'inline-block';
  }
  function aiRenderErr(text) {
    aiStopSpeak();
    const body = document.getElementById('lpAiBody');
    body.innerHTML = '<div class="lpAiErr">' + escHtml(text) + '</div>';
    const retry = document.getElementById('lpAiRetry');
    if (retry) retry.style.display = 'none';
  }
  function aiOpen(payload, opts) {
    opts = opts || {};
    aiStopSpeak();
    const mask = aiModal();
    if (!mask) return;
    aiLastPayload = payload;
    mask.classList.add('show');
    document.getElementById('lpAiTitle').textContent = opts.title || '💡 AI 老师讲讲这道题';
    const sub = document.getElementById('lpAiSub');
    if (sub) sub.textContent = opts.subtitle || '';
    const retry = document.getElementById('lpAiRetry');
    if (retry) retry.style.display = 'none';
    const body = document.getElementById('lpAiBody');

    if (opts.prompt) {
      // 二次确认（连续两次复习没通过时弹出，不直接扣额度）
      body.innerHTML = '<div class="lpAiText">' + escHtml(opts.prompt) + '</div>'
        + '<div class="lpAiActions">'
        + '<button type="button" class="aiGo" id="lpAiGo">✨ 让 AI 讲讲</button>'
        + '<button type="button" class="aiSkip" id="lpAiSkip">先自己再看看</button></div>';
      const go = document.getElementById('lpAiGo');
      const skip = document.getElementById('lpAiSkip');
      if (go) go.onclick = function () {
        const p = Object.assign({}, payload, { mode: payload.mode || 'review' });
        aiOpen(p, { title: opts.title, subtitle: opts.subtitle });
      };
      if (skip) skip.onclick = closeAi;
      return;
    }

    if (!isLoggedIn()) {
      body.innerHTML = '<div class="lpAiErr">登录学生账号后就能用 AI 讲解了（进度同步与错题记录不受影响）。</div>'
        + '<div class="lpAiActions"><button type="button" class="aiGo" id="lpAiToLogin">去登录</button></div>';
      const b = document.getElementById('lpAiToLogin');
      if (b) b.onclick = function () { closeAi(); const panel = document.getElementById('lpCloudPanel'); if (panel) panel.classList.add('show'); renderUI(); };
      return;
    }

    const cacheKey = [payload.mode || 'review', payload.subject || '', payload.knowledge || payload.rootCause || '', String(payload.question || '').slice(0, 80), payload.userAnswer || ''].join('|');
    const cached = aiCacheRead(cacheKey);
    if (cached) { aiRenderText(cached); return; }

    body.innerHTML = '<div class="lpAiLoading"><span class="spin"></span>AI 老师正在思考…<small>通常需要 5–25 秒，请稍等</small></div>';
    const seq = ++aiBusySeq;
    callExplain(payload).then(function (text) {
      if (seq !== aiBusySeq) return;
      aiCacheWrite(cacheKey, text);
      aiRenderText(text);
    }).catch(function (err) {
      if (seq !== aiBusySeq) return;
      aiRenderErr(aiFriendlyError(err));
    });
  }

  // 页面调用：错题复习答错（连续两次失败后由页面弹确认框）
  function aiPromptReview(payload) {
    if (!payload) return;
    const p = Object.assign({ mode: 'review', subject: SUBJECT_CN[payload.subject] || payload.subject || '' }, payload);
    aiOpen(p, {
      title: '💡 这道题卡住了？让 AI 老师换种讲法',
      subtitle: (p.knowledge || p.rootCause || ''),
      prompt: '这道题在间隔复习里已经连续两次没通过了。要不要让 AI 老师用五年级能听懂的话，换一种讲法帮你理一理？'
    });
  }

  // 页面调用：点击根因标签 → 围绕知识点讲，不复述整道题答案
  function aiExplain(payload, opts) {
    if (!payload) return;
    const p = Object.assign({ mode: 'knowledge', subject: SUBJECT_CN[payload.subject] || payload.subject || '' }, payload);
    aiOpen(p, Object.assign({ title: '🏷️ 知识点讲解' + (p.knowledge ? ' · ' + p.knowledge : ''), subtitle: 'AI 老师讲这个知识点，不复述题目答案' }, opts || {}));
  }

  // 常驻「✨ AI 老师」入口：输入任意知识点，或直接点一道待掌握错题让 AI 讲
  function aiHub() {
    const mask = aiModal();
    if (!mask) return;
    mask.classList.add('show');
    aiBusySeq++;
    document.getElementById('lpAiTitle').textContent = '✨ AI 老师 · 随时讲题';
    const sub = document.getElementById('lpAiSub');
    if (sub) sub.textContent = '输入想弄懂的知识点，或直接点一道错题';
    const retry = document.getElementById('lpAiRetry');
    if (retry) retry.style.display = 'none';
    const body = document.getElementById('lpAiBody');

    // 从当前页面文件名推断默认科目
    const file = (location.pathname.split('/').pop() || '').toLowerCase();
    const defSub = SUBJECTS.find(function (s) { return file.indexOf(s) === 0; }) || 'math';
    const stateObj = readJSON(DB_KEY, null) || {};
    const subs = stateObj.subjects || {};

    let html = '<div class="lpAiHub">'
      + '<div class="lpAiHubSec"><b>想弄懂哪个知识点？</b>'
      + '<div class="lpAiHubIn">'
      + '<select id="lpHubSub">' + SUBJECTS.map(function (s) {
          return '<option value="' + s + '"' + (s === defSub ? ' selected' : '') + '>' + (SUBJECT_CN[s] || s) + '</option>';
        }).join('') + '</select>'
      + '<input id="lpHubKp" type="text" maxlength="60" placeholder="如：3 的倍数的特征">'
      + '<button type="button" id="lpHubGo">讲讲</button>'
      + '</div></div>';

    const wrongs = [];
    SUBJECTS.forEach(function (s) {
      ((subs[s] && subs[s].wrong) || []).forEach(function (w) {
        if (!w || w.mastered || (!w.question && !w.qid)) return;
        wrongs.push({ s: s, w: w });
      });
    });
    if (wrongs.length) {
      html += '<div class="lpAiHubSec"><b>我的待掌握错题（' + wrongs.length + '）</b><div class="lpAiHubList">'
        + wrongs.slice(0, 15).map(function (it, i) {
            const title = String(it.w.question || ('第 ' + it.w.qid + ' 题')).replace(/\s+/g, ' ').slice(0, 62);
            return '<button type="button" class="lpAiHubItem" data-i="' + i + '">[' + (SUBJECT_CN[it.s] || it.s) + '] ' + escHtml(title) + '</button>';
          }).join('')
        + '</div></div>';
    } else {
      html += '<div class="lpAiHubTip">错题本还是空的～ 闯关时答错会自动收进来，也可以直接在上方输入知识点提问。</div>';
    }
    html += '</div>';
    body.innerHTML = html;

    const go = document.getElementById('lpHubGo');
    const kpIn = document.getElementById('lpHubKp');
    const subSel = document.getElementById('lpHubSub');
    function askKp() {
      const kp = String(kpIn && kpIn.value || '').trim();
      if (!kp) { if (kpIn) kpIn.focus(); return; }
      const sj = subSel ? subSel.value : defSub;
      aiOpen({ mode: 'knowledge', subject: SUBJECT_CN[sj] || sj, knowledge: kp },
        { title: '🏷️ 知识点讲解 · ' + kp, subtitle: 'AI 老师讲这个知识点，不复述题目答案' });
    }
    if (go) go.onclick = askKp;
    if (kpIn) kpIn.onkeydown = function (e) { if (e.key === 'Enter') askKp(); };
    body.querySelectorAll('.lpAiHubItem').forEach(function (b) {
      b.onclick = function () {
        const it = wrongs[parseInt(b.dataset.i, 10)];
        if (!it) return;
        aiOpen({ mode: 'review', subject: SUBJECT_CN[it.s] || it.s, question: String(it.w.question || ''),
          knowledge: it.w.rootCause || '', rootCause: it.w.rootCause || '', qid: String(it.w.qid || '') },
          { title: '💡 AI 老师讲讲这道错题' });
      };
    });
  }

  // ---------- 进度读写与合并 ----------
  function normalizeFinal(f) {
    const out = { wrongs: {}, best: {}, plan: {} };
    if (!f || typeof f !== 'object') return out;
    if (f.wrongs && typeof f.wrongs === 'object') {
      SUBJECTS.forEach(function (s) {
        if (Array.isArray(f.wrongs[s])) out.wrongs[s] = f.wrongs[s].slice(0, 60);
      });
    }
    if (f.best && typeof f.best === 'object') out.best = Object.assign({}, f.best);
    if (f.plan && typeof f.plan === 'object') {
      SUBJECTS.forEach(function (s) {
        const p = f.plan[s];
        if (Array.isArray(p)) out.plan[s] = p.slice(0, 30);
        else if (p && typeof p === 'object') {
          const arr = [];
          Object.keys(p).forEach(function (k) { arr[Number(k)] = !!p[k]; });
          out.plan[s] = arr;
        }
      });
    }
    return out;
  }
  function mergeFinal(a, b) {
    const A = normalizeFinal(a), B = normalizeFinal(b);
    const out = { wrongs: {}, best: {}, plan: {} };
    SUBJECTS.forEach(function (s) {
      const map = new Map();
      (A.wrongs[s] || []).concat(B.wrongs[s] || []).forEach(function (w) {
        if (!w || w.k == null) return;
        const key = String(w.k);
        const cur = map.get(key);
        const ta = Number(w.at) || 0, tc = cur ? (Number(cur.at) || 0) : -1;
        if (!cur || ta > tc || (ta === tc && (Number(w.n) || 0) > (Number(cur.n) || 0))) {
          map.set(key, Object.assign({}, cur || {}, w));
        }
      });
      out.wrongs[s] = Array.from(map.values())
        .sort(function (x, y) { return (Number(y.at) || 0) - (Number(x.at) || 0); }).slice(0, 60);
      const x = A.best[s], y = B.best[s];
      if (x && y) out.best[s] = (Number(y.score) || 0) > (Number(x.score) || 0) ? y : x;
      else if (x || y) out.best[s] = x || y;
      const pa = A.plan[s] || [], pb = B.plan[s] || [];
      const len = Math.max(pa.length, pb.length);
      const p = new Array(len).fill(false);
      pa.forEach(function (v, i) { p[i] = !!v; });
      pb.forEach(function (v, i) { if (v) p[i] = true; });
      if (len) out.plan[s] = p;
    });
    return out;
  }
  function normalizeState(st) {
    const out = { version: 2, subjects: {}, final: normalizeFinal(st && st[FINAL_FIELD]) };
    SUBJECTS.forEach(function (s) {
      const x = (st && st.subjects && st.subjects[s]) || {};
      out.subjects[s] = {
        progress: Number(x.progress) || 0,
        lastPracticeAt: Number(x.lastPracticeAt) || null,
        wrong: Array.isArray(x.wrong) ? x.wrong : [],
        done: (x.done && typeof x.done === 'object' && !Array.isArray(x.done)) ? x.done : {}
      };
    });
    return out;
  }
  function wrongTime(w) {
    return Math.max(Number(w && w.lastReviewedAt) || 0, Number(w && w.createdAt) || 0);
  }
  function mergeWrongList(a, b) {
    const map = new Map();
    (a || []).concat(b || []).forEach(function (w) {
      if (!w || (w.qid == null && w.id == null)) return;
      const key = String(w.qid != null ? w.qid : w.id);
      const cur = map.get(key);
      if (!cur || wrongTime(w) >= wrongTime(cur)) {
        map.set(key, Object.assign({}, cur || {}, w));
      }
    });
    return Array.from(map.values()).sort(function (x, y) { return wrongTime(y) - wrongTime(x); });
  }
  function mergeDoneMap(a, b) {
    const out = Object.assign({}, a || {});
    Object.keys(b || {}).forEach(function (k) {
      const x = out[k], y = b[k];
      if (!x) out[k] = y;
      else out[k] = {
        ok: ((y.n || 0) > (x.n || 0)) ? !!y.ok : !!x.ok,
        n: Math.max(Number(x.n) || 0, Number(y.n) || 0)
      };
    });
    return out;
  }
  function mergeStates(local, remote) {
    const L = normalizeState(local), R = normalizeState(remote);
    const out = { version: 2, subjects: {}, final: null };
    let changed = false;
    SUBJECTS.forEach(function (s) {
      const a = L.subjects[s], b = R.subjects[s];
      const wrong = mergeWrongList(a.wrong, b.wrong);
      const done = mergeDoneMap(a.done, b.done);
      const progress = Object.keys(done).filter(function (k) { return done[k] && done[k].ok; }).length;
      const lastPracticeAt = Math.max(a.lastPracticeAt || 0, b.lastPracticeAt || 0) || null;
      out.subjects[s] = { progress: progress, lastPracticeAt: lastPracticeAt, wrong: wrong, done: done };
      if (JSON.stringify(out.subjects[s]) !== JSON.stringify(a)) changed = true;
    });
    const fin = mergeFinal(L[FINAL_FIELD], R[FINAL_FIELD]);
    out[FINAL_FIELD] = fin;
    if (JSON.stringify(fin) !== JSON.stringify(L[FINAL_FIELD])) changed = true;
    return { state: out, changed: changed };
  }

  // PostgreSQL RESTful (PostgREST)：
  // 表 learning_state(owner, subject, state_json, updated_at)，主键 (owner, subject)，
  // 受 CHECK 约束只写 chinese/math/english 三行，science 打包进 chinese 行的 __extra 字段；
  // RLS 策略 owner = auth.uid()，仅本人可读写。
  function ownerFilter() {
    return 'owner=eq.' + encodeURIComponent(state.session.uid);
  }
  function fetchRemoteRows() {
    return request('GET', tableBase() + '?select=subject,state_json,updated_at&' + ownerFilter(), undefined, true)
      .then(function (rows) { return Array.isArray(rows) ? rows : []; });
  }
  // 把分科行拼回整包 state（某科还没有记录就留空，交给 mergeStates 用本地补）
  // 同时从 chinese 行的 __extra 字段解包出 science（兼容旧版无 __extra 的云端数据）
  function rowsToState(rows) {
    const st = { version: 2, subjects: {} };
    (rows || []).forEach(function (r) {
      if (r && SUBJECTS.indexOf(r.subject) >= 0 && r.state_json && typeof r.state_json === 'object') {
        const doc = Object.assign({}, r.state_json);
        if (r.subject === 'chinese' && doc[EXTRA_FIELD] && typeof doc[EXTRA_FIELD] === 'object') {
          const extra = doc[EXTRA_FIELD];
          delete doc[EXTRA_FIELD];
          SUBJECTS.forEach(function (s) {
            if (s !== 'chinese' && extra[s] && typeof extra[s] === 'object') st.subjects[s] = extra[s];
          });
          if (extra[FINAL_FIELD] && typeof extra[FINAL_FIELD] === 'object') st[FINAL_FIELD] = extra[FINAL_FIELD];
        }
        st.subjects[r.subject] = doc;
      }
    });
    return st;
  }
  function fetchRemote() {
    return fetchRemoteRows().then(function (rows) {
      if (!rows.length) return null;
      return {
        owner: state.session.uid,
        state: rowsToState(rows),
        updated_at: rows.map(function (r) { return r.updated_at || ''; }).sort().pop()
      };
    });
  }
  // 写入：只写数据库允许的 3 行（chinese/math/english），science 打包进 chinese 行的 __extra；
  // owner 由数据库默认值 auth.uid() 填入；冲突时整行更新
  function saveRemote(snapshot) {
    const ts = new Date().toISOString();
    const subjects = (snapshot && snapshot.subjects) || {};
    const extra = {};
    SUBJECTS.forEach(function (s) {
      if (DB_SUBJECTS.indexOf(s) < 0) extra[s] = subjects[s] || {};
    });
    if (snapshot && snapshot[FINAL_FIELD] && typeof snapshot[FINAL_FIELD] === 'object') {
      extra[FINAL_FIELD] = snapshot[FINAL_FIELD];
    }
    const rows = DB_SUBJECTS.map(function (s) {
      const doc = Object.assign({}, subjects[s] || {});
      if (s === 'chinese') {
        if (Object.keys(extra).length) doc[EXTRA_FIELD] = extra;
        else delete doc[EXTRA_FIELD];
      }
      return {
        subject: s,
        state_json: doc,
        updated_at: ts
      };
    });
    return request('POST', tableBase(), rows, true, 'resolution=merge-duplicates,return=minimal');
  }
  function createRemote(snapshot) { return saveRemote(snapshot); }
  function updateRemote(snapshot) { return saveRemote(snapshot); }

  function localSnapshot() {
    try { return JSON.parse(localStorage.getItem(DB_KEY) || 'null'); }
    catch (e) { return null; }
  }

  // 拉取云端 → 与本地合并 → 写回本地。返回是否改变了本地数据。
  function pullAndMerge() {
    if (!isConfigured() || !isLoggedIn()) return Promise.resolve(false);
    return fetchRemote().then(function (record) {
      if (!record) return false;
      const local = localSnapshot();
      const merged = mergeStates(local, record.state);
      if (merged.changed) {
        silentWrite(DB_KEY, JSON.stringify(merged.state));
        global.dispatchEvent(new CustomEvent('platform:state'));
      }
      return merged.changed;
    });
  }

  // 上传本地数据到云端（先合并一次，避免覆盖云端更新的部分）
  function pushLocal() {
    if (!isConfigured() || !isLoggedIn()) return Promise.resolve(false);
    const local = localSnapshot();
    if (!local) return Promise.resolve(false);
    return fetchRemote().then(function (record) {
      let snapshot = local;
      if (record && record.state) {
        snapshot = mergeStates(local, record.state).state;
        if (JSON.stringify(snapshot) !== JSON.stringify(local)) {
          silentWrite(DB_KEY, JSON.stringify(snapshot));
          global.dispatchEvent(new CustomEvent('platform:state'));
        }
      }
      return saveRemote(snapshot);
    }).then(function () {
      state.lastSyncAt = Date.now();
      state.dirty = false;
      setStatus('synced', '已同步到云端');
      return true;
    });
  }

  // 云端合并改变了本地数据时，刷新页面让各科/入口页的统计视图重新渲染
  function refreshViewsIfNeeded(changed) {
    if (!changed) return false;
    const last = Number(sessionStorage.getItem(RELOAD_FLAG) || 0);
    if (Date.now() - last < 3000) return false;
    try { sessionStorage.setItem(RELOAD_FLAG, String(Date.now())); } catch (e) {}
    global.location.reload();
    return true;
  }

  function syncNow() {
    if (!isConfigured()) { setStatus('idle', '请先配置 CloudBase 环境 ID'); return Promise.resolve(false); }
    if (!isLoggedIn()) { setStatus('idle', '请先登录'); return Promise.resolve(false); }
    if (state.busy) { state.dirty = true; return Promise.resolve(false); }
    state.busy = true;
    setStatus('syncing', '正在同步…');
    let pullChanged = false;
    return pullAndMerge().then(function (changed) {
      pullChanged = changed;
      return pushLocal();
    })
      .catch(function (err) { handleError(err); return false; })
      .then(function (ok) {
        state.busy = false;
        if (state.dirty) { state.dirty = false; return syncNow(); }
        refreshViewsIfNeeded(ok && pullChanged);
        return ok;
      });
  }

  function handleError(err) {
    const msg = err && err.message ? String(err.message) : String(err);
    if (err && (err.status === 401 || /DATABASE_PERMISSION_DENIED|access_token|token.*expired/i.test(msg))) {
      setStatus('error', '登录已失效，请重新登录（本机数据未丢失）');
    } else if (!navigator.onLine || /Failed to fetch|NetworkError|TypeError/i.test(msg)) {
      if (!onCloudHost()) {
        setStatus('error', '个人站域名无法直连云端，请点下方「前往云同步版」使用云同步');
      } else {
        setStatus('offline', '当前离线，进度已保存在本机，联网后自动补传');
      }
    } else if (err && err.status === 404 && /RESOURCE_NOT_FOUND|not exist|table/i.test(msg + ' ' + (err.code || ''))) {
      setStatus('error', '云端尚未创建 ' + (state.config.table || DEFAULT_CONFIG.table) + ' 表，请在 CloudBase 控制台新建');
    } else {
      setStatus('error', '同步失败：' + msg.slice(0, 90));
    }
  }

  function setStatus(code, message) {
    state.status = code;
    state.lastMessage = message || '';
    renderUI();
  }

  // ---------- 监听本地数据写入（含内联 storage.js 的闭包 saveState） ----------
  const origSetItem = Storage.prototype.setItem;
  let suppress = false;
  function silentWrite(key, value) {
    suppress = true;
    try { origSetItem.call(localStorage, key, value); }
    finally { suppress = false; }
  }
  Storage.prototype.setItem = function (key, value) {
    const result = origSetItem.apply(this, arguments);
    if (!suppress && key === DB_KEY && isConfigured() && isLoggedIn()) {
      clearTimeout(state.pendingTimer);
      state.pendingTimer = setTimeout(function () { syncNow(); }, 1500);
    }
    return result;
  };

  // ---------- 悬浮面板 UI ----------
  const STYLE_ID = 'lp-cloud-style';
  const CSS = [
    '#lpCloudFab{position:fixed;right:18px;bottom:18px;z-index:9998;width:52px;height:52px;border-radius:50%;border:none;cursor:pointer;',
    'background:linear-gradient(135deg,#0984e3,#74b9ff);color:#fff;font-size:24px;box-shadow:0 6px 20px rgba(9,132,227,.36);display:flex;align-items:center;justify-content:center;transition:transform .2s}',
    '#lpCloudFab:hover{transform:translateY(-2px) scale(1.04)}',
    '#lpCloudFab .dot{position:absolute;top:6px;right:6px;width:10px;height:10px;border-radius:50%;background:#ffd166;border:2px solid #fff}',
    '#lpCloudFab.online .dot{background:#2ecc71}',
    '#lpCloudFab.error .dot{background:#ff6b6b}',
    '#lpCloudPanel{position:fixed;right:18px;bottom:80px;z-index:9999;width:340px;max-width:calc(100vw - 36px);max-height:calc(100vh - 110px);overflow:auto;',
    'background:#fff;color:#2b2d42;border-radius:18px;box-shadow:0 16px 48px rgba(20,60,120,.24);border:1px solid #e8e9f3;padding:18px;display:none;font-size:13px;line-height:1.55}',
    '#lpCloudPanel.show{display:block}',
    '#lpCloudPanel h3{margin:0 0 4px;font-size:16px;font-weight:800;display:flex;justify-content:space-between;align-items:center}',
    '#lpCloudPanel h3 button{border:none;background:none;font-size:18px;cursor:pointer;color:#6b6f83}',
    '#lpCloudStatus{border-radius:10px;padding:8px 10px;margin:10px 0;font-size:12px;background:#f4f6fb;color:#6b6f83}',
    '#lpCloudStatus.synced{background:#eafaf5;color:#0b7d6b}',
    '#lpCloudStatus.offline,#lpCloudStatus.error{background:#fff3e6;color:#b36100}',
    '#lpCloudPanel label{display:block;font-size:12px;font-weight:700;color:#6b6f83;margin:8px 0 3px}',
    '#lpCloudPanel input{width:100%;box-sizing:border-box;border:1px solid #dfe3f0;border-radius:9px;padding:7px 10px;font-size:13px;color:#2b2d42;outline:none}',
    '#lpCloudPanel input:focus{border-color:#0984e3}',
    '#lpCloudPanel .row{display:flex;gap:8px;margin-top:10px}',
    '#lpCloudPanel button.primary{flex:1;border:none;border-radius:10px;padding:8px 10px;background:#0984e3;color:#fff;font-weight:700;font-size:13px;cursor:pointer}',
    '#lpCloudPanel button.ghost{flex:1;border:1px solid #dfe3f0;border-radius:10px;padding:8px 10px;background:#fff;color:#2b2d42;font-weight:700;font-size:13px;cursor:pointer}',
    '#lpCloudPanel .hint{font-size:11.5px;color:#8a8fa3;margin-top:10px;border-top:1px dashed #e8e9f3;padding-top:8px}',
    '#lpCloudPanel .msg{min-height:18px;margin-top:8px;font-size:12px;color:#c0392b}',
    '#lpCloudPanel .hidden{display:none}',
    '#lpLocalBanner{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:9997;display:none;align-items:center;gap:6px;max-width:calc(100vw - 92px);padding:9px 14px;border-radius:999px;background:rgba(43,45,66,.92);color:#fff;font-size:12.5px;line-height:1.3;box-shadow:0 8px 24px rgba(20,60,120,.25);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#lpLocalBanner.show{display:flex}',
    '#lpLocalBanner b{color:#ffd166}',
    '#lpAiMask{position:fixed;left:0;right:0;top:0;bottom:0;z-index:10000;background:rgba(20,30,50,.45);display:none;align-items:flex-end;justify-content:center}',
    '#lpAiMask.show{display:flex}',
    '@media(min-width:640px){#lpAiMask{align-items:center;padding:20px}}',
    '#lpAiModal{width:100%;max-width:440px;max-height:82vh;overflow:auto;box-sizing:border-box;background:#fff;color:#2b2d42;border-radius:20px 20px 0 0;padding:20px 20px 16px;box-shadow:0 -8px 40px rgba(20,60,120,.3);font-family:inherit}',
    '@media(min-width:640px){#lpAiModal{border-radius:20px}}',
    '#lpAiModal h4{margin:0 0 4px;font-size:17px;font-weight:800}',
    '#lpAiSub{font-size:12px;color:#8a8fa3;margin-bottom:8px}',
    '#lpAiBody{font-size:14px;line-height:1.7;min-height:60px}',
    '#lpAiBody .lpAiText{white-space:pre-wrap;background:#f7f9fd;border-radius:12px;padding:12px 14px}',
    '#lpAiBody .lpAiSpeakRow{margin-top:10px}',
    '#lpAiBody .lpAiSpeakBtn{border:1px solid #c9c2ff;border-radius:999px;padding:7px 14px;background:#f3f0ff;color:#5b4bd6;font-weight:700;font-size:13px;cursor:pointer}',
    '#lpAiBody .lpAiSpeakBtn.speaking{background:#6c5ce7;color:#fff;border-color:#6c5ce7}',
    '#lpAiBody .lpAiFoot{font-size:11px;color:#8a8fa3;margin-top:8px}',
    '#lpAiBody .lpAiErr{background:#fff5e8;color:#b36100;border-radius:12px;padding:12px 14px;font-size:13px;line-height:1.6}',
    '#lpAiBody .lpAiLoading{display:flex;align-items:center;gap:8px;flex-wrap:wrap;color:#6b6f83;font-size:13px;padding:8px 2px}',
    '#lpAiBody .lpAiLoading small{width:100%;font-size:11.5px;color:#9aa0b4}',
    '#lpAiBody .spin{width:14px;height:14px;border:2px solid #d6e4ff;border-top-color:#0984e3;border-radius:50%;animation:lpSpin .9s linear infinite}',
    '@keyframes lpSpin{to{transform:rotate(360deg)}}',
    '#lpAiBody .lpAiActions{display:flex;gap:8px;margin-top:12px}',
    '#lpAiBody .aiGo{flex:1;border:none;border-radius:10px;padding:9px 12px;background:#0984e3;color:#fff;font-weight:700;font-size:13px;cursor:pointer}',
    '#lpAiBody .aiSkip{flex:1;border:1px solid #dfe3f0;border-radius:10px;padding:9px 12px;background:#fff;color:#2b2d42;font-weight:700;font-size:13px;cursor:pointer}',
    '#lpAiModal .aiRow{display:flex;gap:8px;margin-top:14px;justify-content:flex-end}',
    '#lpAiModal .aiRow button{border:1px solid #dfe3f0;border-radius:10px;padding:8px 14px;background:#fff;color:#2b2d42;font-weight:700;font-size:13px;cursor:pointer}',
    '#lpAiRetry{display:none}',
    '#lpAiFab{position:fixed;right:80px;bottom:18px;z-index:9998;border:none;border-radius:999px;padding:0 16px;height:52px;',
    'background:linear-gradient(135deg,#6c5ce7,#a29bfe);color:#fff;font-weight:800;font-size:14px;font-family:inherit;',
    'box-shadow:0 6px 20px rgba(108,92,231,.38);cursor:pointer;display:flex;align-items:center;gap:4px;transition:transform .2s}',
    '#lpAiFab:hover{transform:translateY(-2px) scale(1.03)}',
    '#lpAiBody .lpAiHubSec{margin-bottom:14px}',
    '#lpAiBody .lpAiHubSec b{display:block;font-size:13px;margin-bottom:6px;color:#2b2d42}',
    '#lpAiBody .lpAiHubIn{display:flex;gap:6px;flex-wrap:wrap}',
    '#lpAiBody .lpAiHubIn input{flex:1;min-width:140px;box-sizing:border-box;border:1px solid #dfe3f0;border-radius:10px;padding:8px 10px;font-size:13px;outline:none}',
    '#lpAiBody .lpAiHubIn input:focus{border-color:#0984e3}',
    '#lpAiBody .lpAiHubIn select{border:1px solid #dfe3f0;border-radius:10px;padding:8px;font-size:13px;background:#fff;color:#2b2d42}',
    '#lpAiBody .lpAiHubIn button{border:none;border-radius:10px;padding:8px 14px;background:#0984e3;color:#fff;font-weight:700;font-size:13px;cursor:pointer}',
    '#lpAiBody .lpAiHubList{display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto}',
    '#lpAiBody .lpAiHubItem{text-align:left;border:1px solid #e8e9f3;border-radius:10px;padding:8px 10px;background:#f7f9fd;color:#2b2d42;font-size:12.5px;cursor:pointer}',
    '#lpAiBody .lpAiHubItem:hover{border-color:#a29bfe;background:#f3f0ff}',
    '#lpAiBody .lpAiHubTip{font-size:12px;color:#8a8fa3;line-height:1.6}'
  ].join('');

  function ensureUI() {
    if (document.getElementById('lpCloudFab')) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);

    const fab = document.createElement('button');
    fab.id = 'lpCloudFab';
    fab.type = 'button';
    fab.title = '云同步设置';
    fab.innerHTML = '☁️<span class="dot"></span>';
    fab.onclick = function () {
      const panel = document.getElementById('lpCloudPanel');
      panel.classList.toggle('show');
      if (panel.classList.contains('show')) renderUI();
    };

    // 常驻「✨ AI 老师」入口，首页与四科页面共用，无需绕进错题本找小按钮
    const aiFab = document.createElement('button');
    aiFab.id = 'lpAiFab';
    aiFab.type = 'button';
    aiFab.title = '让 AI 老师讲题或讲知识点';
    aiFab.innerHTML = '✨ AI 老师';
    aiFab.onclick = aiHub;
    document.body.appendChild(aiFab);

    const panel = document.createElement('div');
    panel.id = 'lpCloudPanel';
    panel.innerHTML = [
      '<h3>☁️ 云同步（腾讯云开发）<button type="button" id="lpCloudClose">×</button></h3>',
      '<div id="lpCloudStatus">本地模式：进度仅保存在本机</div>',
      '<div id="lpCloudConfigBox">',
      '  <label>云开发环境 ID</label><input id="lpEnv" placeholder="如 wonderful-planarian-xxxx">',
      '  <label>数据表名（默认 learning_state）</label><input id="lpCollection" placeholder="learning_state">',
      '  <div class="row"><button type="button" class="primary" id="lpSaveCfg">保存配置</button></div>',
      '</div>',
      '<div id="lpCloudAuthBox" class="hidden">',
      '  <label>学生账号（老师发放，可填中文名或英文登录名）</label><input id="lpUser" placeholder="如 文枫 / 豆豆 / wenfeng">',
      '  <label>密码</label><input id="lpPass" type="password" placeholder="密码">',
      '  <div class="row"><button type="button" class="primary" id="lpAuthBtn">登录并同步</button></div>',
      '</div>',
      '<div id="lpCloudLoginBox" class="hidden">',
      '  <div class="row"><button type="button" class="primary" id="lpSyncBtn">立即同步</button><button type="button" class="ghost" id="lpLogoutBtn">退出登录</button></div>',
      '</div>',
      '<div id="lpCloudAccountBox" class="hidden">',
      '  <div style="border-top:1px solid #e8e9f3;margin-top:12px;padding-top:10px;font-size:12px;font-weight:800;color:#6b6f83">账号设置（学生可自行修改）</div>',
      '  <label>新用户名（仅字母/数字/_ . -，不支持中文）</label><input id="lpNewUsername" placeholder="新用户名">',
      '  <div class="row"><button type="button" class="ghost" id="lpChangeUserBtn">修改用户名</button></div>',
      '  <label>当前密码</label><input id="lpOldPwd" type="password" placeholder="输入当前密码">',
      '  <label>新密码（8-64 位，需含字母和数字）</label><input id="lpNewPwd" type="password" placeholder="新密码">',
      '  <label>确认新密码</label><input id="lpNewPwd2" type="password" placeholder="再输入一次新密码">',
      '  <div class="row"><button type="button" class="primary" id="lpChangePwdBtn">修改密码</button></div>',
      '</div>',
      '<div class="msg" id="lpCloudMsg"></div>',
      '<div id="lpCloudGuide" class="hidden" style="border-top:1px solid #eee;margin-top:8px;padding-top:8px">',
      '  <div style="font-size:12px;line-height:1.5;color:#666;margin-bottom:6px">当前是个人站离线版，受浏览器跨域安全策略限制无法直连云端。要跨设备同步进度，请前往腾讯云开发托管的「云同步版」：</div>',
      '  <a href="' + CLOUD_URL + '" style="display:inline-block;padding:6px 12px;background:#0b7d6b;color:#fff;border-radius:6px;text-decoration:none;font-size:12px">前往云同步版 ↗</a>',
      '</div>',
      '<div class="hint">离线照常做题，联网后自动补传；环境已内置，账号由老师统一开通，云数据经行级权限隔离、仅本人可读写。</div>'
    ].join('');
    document.body.appendChild(fab);
    document.body.appendChild(panel);

    // 未登录时的轻量提示条：告诉学生现在写本机、登录后自动同步
    const banner = document.createElement('div');
    banner.id = 'lpLocalBanner';
    banner.title = '点击登录，登录后自动同步';
    banner.innerHTML = '💾 <span><b>未登录</b>：进度只保存在本机，登录后自动同步</span><span id="lpBannerX" style="margin-left:2px;opacity:.65;font-size:14px">×</span>';
    banner.onclick = function () {
      panel.classList.add('show');
      renderUI();
      const u = document.getElementById('lpUser');
      if (u) setTimeout(function () { try { u.focus(); } catch (e) {} }, 60);
    };
    const bx = document.getElementById('lpBannerX');
    if (bx) bx.onclick = function (ev) {
      ev.stopPropagation();
      try { sessionStorage.setItem('lp_local_banner_off', '1'); } catch (e) {}
      banner.classList.remove('show');
    };
    document.body.appendChild(banner);

    // AI 讲解弹层（单实例，所有页面共用）
    const mask = document.createElement('div');
    mask.id = 'lpAiMask';
    mask.innerHTML = [
      '<div id="lpAiModal" role="dialog" aria-modal="true">',
      '  <h4 id="lpAiTitle">💡 AI 老师讲讲这道题</h4>',
      '  <div id="lpAiSub"></div>',
      '  <div id="lpAiBody"></div>',
      '  <div class="aiRow"><button type="button" id="lpAiRetry">重新讲一次</button><button type="button" id="lpAiClose">关闭</button></div>',
      '</div>'
    ].join('');
    document.body.appendChild(mask);
    document.getElementById('lpAiClose').onclick = closeAi;
    document.getElementById('lpAiRetry').onclick = function () {
      if (!aiLastPayload) return;
      const p = aiLastPayload;
      aiOpen(p, { title: document.getElementById('lpAiTitle').textContent, subtitle: document.getElementById('lpAiSub').textContent });
    };
    mask.onclick = function (e) { if (e.target === mask) closeAi(); };

    document.getElementById('lpCloudClose').onclick = function () { panel.classList.remove('show'); };
    document.getElementById('lpSaveCfg').onclick = function () {
      state.config = {
        env: document.getElementById('lpEnv').value.trim(),
        table: document.getElementById('lpCollection').value.trim() || DEFAULT_CONFIG.table
      };
      writeJSON(CFG_KEY, state.config);
      showMsg(isConfigured() ? '配置已保存，请登录学生账号' : '环境 ID 不能为空', !isConfigured());
      renderUI();
    };
    document.getElementById('lpAuthBtn').onclick = function () {
      if (!onCloudHost()) {
        showMsg('个人站域名无法直连云端，请点下方「前往云同步版」使用云同步', true);
        return;
      }
      const u = document.getElementById('lpUser').value.trim();
      const p = document.getElementById('lpPass').value;
      if (!u || !p) { showMsg('请填写用户名和密码', true); return; }
      showMsg('登录中…');
      login(u, p).then(function () {
        showMsg('登录成功，正在拉取云端进度…');
        return syncNow();
      }).then(function (ok) {
        if (ok) showMsg('同步完成，进度已与云端合并');
        renderUI();
      }).catch(function (err) {
        let em = err.message || '登录失败';
        if (/invalid_username_or_password|username or password|4043/i.test(String(em))) em = '用户名或密码不正确';
        showMsg(em, true);
        renderUI();
      });
    };
    document.getElementById('lpSyncBtn').onclick = function () {
      syncNow().then(function (ok) {
        if (ok) showMsg('同步成功');
        else showMsg(state.lastMessage, state.status === 'error');
      });
    };
    document.getElementById('lpLogoutBtn').onclick = function () {
      logout().then(function () { showMsg('已退出登录'); renderUI(); });
    };
    document.getElementById('lpChangeUserBtn').onclick = function () {
      if (!isLoggedIn()) { showMsg('请先登录', true); return; }
      const nu = document.getElementById('lpNewUsername').value.trim();
      if (!nu) { showMsg('请输入新用户名', true); return; }
      if (/[\u4e00-\u9fa5]/.test(nu)) { showMsg('用户名不支持中文，请用字母、数字或 _ . -（中文名请用显示昵称）', true); return; }
      if (!/^[A-Za-z0-9_.\-]{2,48}$/.test(nu)) { showMsg('用户名需为 2-48 位字母、数字或 _ . -', true); return; }
      if (nu === state.session.username) { showMsg('新用户名与当前用户名相同', true); return; }
      showMsg('正在修改用户名…');
      changeUsername(nu).then(function () {
        document.getElementById('lpNewUsername').value = '';
        showMsg('用户名已改为 ' + nu + '，下次请用新用户名登录');
        renderUI();
      }).catch(function (err) {
        showMsg('修改失败：' + ((err && err.message) || err), true);
      });
    };
    document.getElementById('lpChangePwdBtn').onclick = function () {
      if (!isLoggedIn()) { showMsg('请先登录', true); return; }
      const o = document.getElementById('lpOldPwd').value;
      const n = document.getElementById('lpNewPwd').value;
      const n2 = document.getElementById('lpNewPwd2').value;
      if (!o || !n || !n2) { showMsg('请填写当前密码、新密码和确认密码', true); return; }
      if (n !== n2) { showMsg('两次输入的新密码不一致', true); return; }
      if (n.length < 8 || n.length > 64) { showMsg('新密码长度需为 8-64 位', true); return; }
      if (!(/[A-Za-z]/.test(n) && /\d/.test(n))) {
        showMsg('新密码需同时包含字母和数字', true); return;
      }
      if (/\s/.test(n)) { showMsg('新密码不能包含空格', true); return; }
      if (n === o) { showMsg('新密码不能与当前密码相同', true); return; }
      if (state.session.username && n.toLowerCase().indexOf(String(state.session.username).toLowerCase()) >= 0) {
        showMsg('新密码不能包含用户名', true); return;
      }
      showMsg('正在修改密码…');
      changePassword(o, n).then(function () {
        document.getElementById('lpOldPwd').value = '';
        document.getElementById('lpNewPwd').value = '';
        document.getElementById('lpNewPwd2').value = '';
        showMsg('密码修改成功，其他设备需用新密码重新登录');
      }).catch(function (err) {
        showMsg('修改失败：' + ((err && err.message) || err), true);
      });
    };
  }

  function showMsg(text, isError) {
    const el = document.getElementById('lpCloudMsg');
    if (el) { el.textContent = text || ''; el.style.color = isError ? '#c0392b' : '#0b7d6b'; }
  }

  function renderUI() {
    const fab = document.getElementById('lpCloudFab');
    const statusEl = document.getElementById('lpCloudStatus');
    const cfgBox = document.getElementById('lpCloudConfigBox');
    const authBox = document.getElementById('lpCloudAuthBox');
    const loginBox = document.getElementById('lpCloudLoginBox');
    const accountBox = document.getElementById('lpCloudAccountBox');
    const guide = document.getElementById('lpCloudGuide');
    if (!fab || !statusEl) return;
    if (guide) guide.classList.toggle('hidden', onCloudHost());
    const banner = document.getElementById('lpLocalBanner');
    if (banner) {
      let off = false;
      try { off = sessionStorage.getItem('lp_local_banner_off') === '1'; } catch (e) {}
      banner.classList.toggle('show', isConfigured() && !isLoggedIn() && onCloudHost() && !off);
    }

    fab.className = isLoggedIn() ? 'online' : (state.status === 'error' ? 'error' : '');
    let text = '本地模式：进度仅保存在本机，登录后自动同步';
    if (!isConfigured()) text = '本地模式：填写 CloudBase 环境 ID 后开启云同步';
    else if (isLoggedIn()) {
      text = '已登录：' + (state.session.displayName || state.session.username);
      if (state.lastSyncAt) text += ' · 上次同步 ' + new Date(state.lastSyncAt).toLocaleTimeString('zh-CN', { hour12: false });
      if (state.lastMessage && state.status !== 'synced') text += ' · ' + state.lastMessage;
    } else if (state.lastMessage) text = state.lastMessage;
    statusEl.textContent = text;
    statusEl.className = state.status === 'synced' ? 'synced' : (state.status === 'error' || state.status === 'offline' ? state.status : '');

    cfgBox.classList.toggle('hidden', isConfigured()); // 环境已内置，配置区不再打扰学生；仅未配置时露出
    const envIn = document.getElementById('lpEnv'), collIn = document.getElementById('lpCollection');
    if (envIn && !envIn.value) envIn.value = state.config.env || '';
    if (collIn && !collIn.value) collIn.value = state.config.table || DEFAULT_CONFIG.table;
    authBox.classList.toggle('hidden', !isConfigured() || isLoggedIn());
    loginBox.classList.toggle('hidden', !isLoggedIn());
    if (accountBox) accountBox.classList.toggle('hidden', !isLoggedIn());
  }

  // ---------- 启动 ----------
  function boot() {
    ensureUI();
    renderUI();
    if (onCloudHost() && isConfigured() && isLoggedIn()) {
      // 本地优先：先用 localStorage 渲染，再异步拉云端最新状态做合并覆盖
      pullAndMerge().then(function (changed) {
        setStatus('synced', changed ? '已拉取云端最新进度' : '已连接云端');
        state.lastSyncAt = Date.now();
        refreshViewsIfNeeded(changed);
      }).catch(function (err) { handleError(err); });
      setTimeout(function () { if (state.dirty || navigator.onLine) syncNow(); }, 1200);
    } else if (isConfigured() && !isLoggedIn()) {
      setStatus('idle', '未登录：进度只保存在本机，登录后自动同步');
    }
    global.addEventListener('online', function () { if (isLoggedIn()) syncNow(); });
    global.addEventListener('offline', function () { setStatus('offline', '当前离线，进度已保存在本机'); });
  }

  global.PlatformCloud = {
    DEFAULT_CONFIG, state,
    configure: function (c) {
      state.config = Object.assign({}, DEFAULT_CONFIG, state.config, c);
      writeJSON(CFG_KEY, state.config);
      renderUI();
      return state.config;
    },
    login, logout, syncNow, pullAndMerge, pushLocal,
    fetchRemote, mergeStates, normalizeState, fromEJSON,
    isConfigured, isLoggedIn,
    aiExplain, aiPromptReview, aiOpen, aiHub, callExplain
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
