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
  const SUBJECTS = ['chinese', 'math', 'english'];

  const DEFAULT_CONFIG = {
    env: 'wonderful-planarian-d4b4568c9394', // CloudBase 环境 ID（体验版，ap-shanghai）
    table: 'lp_progress'                     // PostgreSQL 表名，含 owner/state/updated_at 列
  };
  // 免费体验版只允许已加白名单的 CloudBase 托管域名直连网关；
  // 个人站域名（github.io）受 CORS 限制，需跳转到该云同步版入口使用云同步。
  const CLOUD_HOST = DEFAULT_CONFIG.env + '-1341934034.tcloudbaseapp.com';
  const CLOUD_URL = 'https://' + CLOUD_HOST + '/learning-platform/';
  function onCloudHost() { return location.hostname === CLOUD_HOST; }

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
          const err = new Error(data.message || data.code || ('HTTP ' + res.status));
          err.status = res.status;
          err.code = data.code;
          throw err;
        }
        return fromEJSON(data);
      });
    });
  }

  function login(username, password) {
    // CloudBase 用户名密码登录：POST /auth/v1/signin
    return request('POST', gateway() + '/auth/v1/signin', {
      username: username, password: password
    }, false).then(function (u) {
      if (!u.access_token) throw new Error('登录响应缺少 access_token');
      state.session = {
        username: username,
        uid: u.sub || username,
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

  // ---------- 进度读写与合并 ----------
  function normalizeState(st) {
    const out = { version: 2, subjects: {} };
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
    const out = { version: 2, subjects: {} };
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
    return { state: out, changed: changed };
  }

  // PostgreSQL RESTful (PostgREST)：每行由 owner(=auth.uid()) 唯一标识，RLS 隔离
  function ownerFilter() {
    return 'owner=eq.' + encodeURIComponent(state.session.uid);
  }
  function fetchRemote() {
    return request('GET', tableBase() + '?select=owner,state,updated_at&' + ownerFilter(), undefined, true)
      .then(function (rows) { return (Array.isArray(rows) && rows[0]) || null; });
  }
  function createRemote(snapshot) {
    // upsert：不存在则插入（owner 由数据库默认值 auth.uid() 填入），已存在则合并更新
    return request('POST', tableBase(), {
      state: snapshot, updated_at: new Date().toISOString()
    }, true, 'resolution=merge-duplicates,return=minimal');
  }
  function updateRemote(snapshot) {
    return request('PATCH', tableBase() + '?' + ownerFilter(), {
      state: snapshot, updated_at: new Date().toISOString()
    }, true);
  }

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
      if (record && record.owner) return updateRemote(snapshot);
      return createRemote(snapshot);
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
    '#lpCloudPanel .hidden{display:none}'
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

    const panel = document.createElement('div');
    panel.id = 'lpCloudPanel';
    panel.innerHTML = [
      '<h3>☁️ 云同步（腾讯云开发）<button type="button" id="lpCloudClose">×</button></h3>',
      '<div id="lpCloudStatus">本地模式：进度仅保存在本机</div>',
      '<div id="lpCloudConfigBox">',
      '  <label>云开发环境 ID</label><input id="lpEnv" placeholder="如 wonderful-planarian-xxxx">',
      '  <label>数据表名（默认 lp_progress）</label><input id="lpCollection" placeholder="lp_progress">',
      '  <div class="row"><button type="button" class="primary" id="lpSaveCfg">保存配置</button></div>',
      '</div>',
      '<div id="lpCloudAuthBox" class="hidden">',
      '  <label>学生账号（老师发放）</label><input id="lpUser" placeholder="用户名">',
      '  <label>密码</label><input id="lpPass" type="password" placeholder="密码">',
      '  <div class="row"><button type="button" class="primary" id="lpAuthBtn">登录并同步</button></div>',
      '</div>',
      '<div id="lpCloudLoginBox" class="hidden">',
      '  <div class="row"><button type="button" class="primary" id="lpSyncBtn">立即同步</button><button type="button" class="ghost" id="lpLogoutBtn">退出登录</button></div>',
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
        showMsg(err.message || '登录失败', true);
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
    const guide = document.getElementById('lpCloudGuide');
    if (!fab || !statusEl) return;
    if (guide) guide.classList.toggle('hidden', onCloudHost());

    fab.className = isLoggedIn() ? 'online' : (state.status === 'error' ? 'error' : '');
    let text = '本地模式：进度仅保存在本机';
    if (!isConfigured()) text = '本地模式：填写 CloudBase 环境 ID 后开启云同步';
    else if (isLoggedIn()) {
      text = '已登录：' + state.session.username;
      if (state.lastSyncAt) text += ' · 上次同步 ' + new Date(state.lastSyncAt).toLocaleTimeString('zh-CN', { hour12: false });
      if (state.lastMessage && state.status !== 'synced') text += ' · ' + state.lastMessage;
    } else if (state.lastMessage) text = state.lastMessage;
    statusEl.textContent = text;
    statusEl.className = state.status === 'synced' ? 'synced' : (state.status === 'error' || state.status === 'offline' ? state.status : '');

    cfgBox.classList.toggle('hidden', isConfigured() && isLoggedIn());
    const envIn = document.getElementById('lpEnv'), collIn = document.getElementById('lpCollection');
    if (envIn && !envIn.value) envIn.value = state.config.env || '';
    if (collIn && !collIn.value) collIn.value = state.config.table || DEFAULT_CONFIG.table;
    authBox.classList.toggle('hidden', !isConfigured() || isLoggedIn());
    loginBox.classList.toggle('hidden', !isLoggedIn());
  }

  // ---------- 启动 ----------
  function boot() {
    ensureUI();
    renderUI();
    if (onCloudHost() && isConfigured() && isLoggedIn()) {
      pullAndMerge().then(function (changed) {
        setStatus('synced', changed ? '已拉取云端最新进度' : '已连接云端');
        state.lastSyncAt = Date.now();
        refreshViewsIfNeeded(changed);
      }).catch(function (err) { handleError(err); });
      setTimeout(function () { if (state.dirty || navigator.onLine) syncNow(); }, 1200);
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
    isConfigured, isLoggedIn
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
