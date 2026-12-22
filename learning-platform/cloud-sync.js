/* ============================================================
 * cloud-sync.js —— 五年级速成宝典 · LeanCloud 云同步适配器
 * ------------------------------------------------------------
 * 设计要点：
 *   1) 本地优先：所有数据仍以 localStorage 为准，断网/未登录照常做题；
 *   2) 无外部 SDK 依赖：直接调用 LeanCloud REST API（国内版 / 国际版通用，
 *      只需在面板里填应用凭证页给出的 App ID、App Key 与服务器地址）；
 *   3) 自动同步：拦截 localStorage 写入 → 防抖上传；页面打开/登录成功 →
 *      拉取云端并与本地按时间戳合并，避免多设备或清缓存后丢失进度；
 *   4) 安全：前端只使用 App ID + App Key + sessionToken，绝不接触 Master Key；
 *      每条进度记录带 ACL，仅创建者本人可读写。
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
    appId: '',
    appKey: '',
    server: 'https://us-api.leancloud.app', // 国际版默认；国内版填控制台显示的服务器地址
    className: 'LPProgress'
  };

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
  function stripSlash(s) { return String(s || '').replace(/\/+$/, ''); }
  function isConfigured() {
    const c = state.config;
    return !!(c && c.appId && c.appKey && c.server);
  }
  function isLoggedIn() {
    return !!(state.session && state.session.sessionToken && state.session.objectId);
  }
  function apiBase() {
    return stripSlash(state.config.server) + '/1.1';
  }
  function lcHeaders(withSession) {
    const h = {
      'X-LC-Id': state.config.appId,
      'X-LC-Key': state.config.appKey,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };
    if (withSession && isLoggedIn()) h['X-LC-Session'] = state.session.sessionToken;
    return h;
  }

  // ---------- LeanCloud REST 请求 ----------
  function request(method, path, body, withSession) {
    if (!isConfigured()) return Promise.reject(new Error('尚未配置 LeanCloud 应用凭证'));
    const opt = { method, headers: lcHeaders(withSession) };
    if (body !== undefined) opt.body = JSON.stringify(body);
    return fetch(apiBase() + path, opt).then(function (res) {
      return res.text().then(function (text) {
        let data = {};
        try { data = text ? JSON.parse(text) : {}; }
        catch (e) { data = { error: text }; }
        if (!res.ok) {
          const err = new Error(data.error || ('HTTP ' + res.status));
          err.status = res.status;
          err.code = data.code;
          throw err;
        }
        return data;
      });
    });
  }

  function register(username, password) {
    return request('POST', '/users', { username: username, password: password }, false)
      .then(function (u) {
        state.session = { objectId: u.objectId, username: u.username, sessionToken: u.sessionToken };
        writeJSON(SESSION_KEY, state.session);
        return state.session;
      });
  }
  function login(username, password) {
    return request('POST', '/login', { username: username, password: password }, false)
      .then(function (u) {
        state.session = { objectId: u.objectId, username: u.username, sessionToken: u.sessionToken };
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

  function fetchRemote() {
    const where = encodeURIComponent(JSON.stringify({ owner: state.session.objectId }));
    return request('GET', '/classes/' + encodeURIComponent(state.config.className) + '?where=' + where + '&limit=1', undefined, true)
      .then(function (res) { return (res.results && res.results[0]) || null; });
  }
  function createRemote(snapshot) {
    const acl = {};
    acl[state.session.objectId] = { read: true, write: true };
    return request('POST', '/classes/' + encodeURIComponent(state.config.className), {
      owner: state.session.objectId,
      acl: acl,
      state: snapshot
    }, true);
  }
  function updateRemote(objectId, snapshot) {
    return request('PUT', '/classes/' + encodeURIComponent(state.config.className) + '/' + encodeURIComponent(objectId), {
      state: snapshot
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
      if (!record) return false; // 云端暂无记录，等待首次上传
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
      if (record && record.objectId) return updateRemote(record.objectId, snapshot);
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
    if (!isConfigured()) { setStatus('idle', '请先配置 LeanCloud 应用凭证'); return Promise.resolve(false); }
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
        if (ok && !refreshViewsIfNeeded(pullChanged)) return ok;
        return ok;
      });
  }

  function handleError(err) {
    const msg = err && err.message ? String(err.message) : String(err);
    if (err && (err.status === 401 || err.status === 403 || err.code === 211)) {
      state.session = null;
      try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
      setStatus('error', '登录已失效，请重新登录（本机数据未丢失）');
    } else if (!navigator.onLine || /Failed to fetch|NetworkError|TypeError/i.test(msg)) {
      setStatus('offline', '当前离线，进度已保存在本机，联网后自动补传');
    } else if (/Class.*not exist|Cannot find class|404/i.test(msg) && err && err.status === 404) {
      setStatus('error', '云端尚未创建 LPProgress 数据表，请在 LeanCloud 控制台新建该 Class');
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
    '#lpCloudPanel .tabs{display:flex;gap:6px;margin-top:10px}',
    '#lpCloudPanel .tabs button{flex:1;border:1px solid #dfe3f0;background:#f8f9fd;border-radius:8px;padding:5px;font-size:12px;cursor:pointer;color:#6b6f83;font-weight:700}',
    '#lpCloudPanel .tabs button.active{background:#eaf4ff;border-color:#74b9ff;color:#0984e3}',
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
      '<h3>☁️ 云同步（LeanCloud）<button type="button" id="lpCloudClose">×</button></h3>',
      '<div id="lpCloudStatus">本地模式：进度仅保存在本机</div>',
      '<div id="lpCloudConfigBox">',
      '  <label>App ID</label><input id="lpAppId" placeholder="从 LeanCloud 应用凭证复制">',
      '  <label>App Key</label><input id="lpAppKey" placeholder="从 LeanCloud 应用凭证复制">',
      '  <label>服务器地址</label><input id="lpServer" placeholder="https://us-api.leancloud.app">',
      '  <div class="row"><button type="button" class="primary" id="lpSaveCfg">保存配置</button></div>',
      '</div>',
      '<div id="lpCloudAuthBox" class="hidden">',
      '  <div class="tabs"><button type="button" id="lpTabLogin" class="active">登录</button><button type="button" id="lpTabReg">注册账号</button></div>',
      '  <label>用户名（建议用「班级+姓名」）</label><input id="lpUser" placeholder="如 五1班_张小明">',
      '  <label>密码</label><input id="lpPass" type="password" placeholder="至少 6 位">',
      '  <div class="row"><button type="button" class="primary" id="lpAuthBtn">登录并同步</button></div>',
      '</div>',
      '<div id="lpCloudLoginBox" class="hidden">',
      '  <div class="row"><button type="button" class="primary" id="lpSyncBtn">立即同步</button><button type="button" class="ghost" id="lpLogoutBtn">退出登录</button></div>',
      '</div>',
      '<div class="msg" id="lpCloudMsg"></div>',
      '<div class="hint">离线照常做题，联网后自动补传；云数据仅本人可读写。首次使用需在 LeanCloud 控制台创建 <b>LPProgress</b> 数据表。</div>'
    ].join('');
    document.body.appendChild(fab);
    document.body.appendChild(panel);

    document.getElementById('lpCloudClose').onclick = function () { panel.classList.remove('show'); };
    document.getElementById('lpSaveCfg').onclick = function () {
      state.config = {
        appId: document.getElementById('lpAppId').value.trim(),
        appKey: document.getElementById('lpAppKey').value.trim(),
        server: document.getElementById('lpServer').value.trim() || DEFAULT_CONFIG.server,
        className: DEFAULT_CONFIG.className
      };
      writeJSON(CFG_KEY, state.config);
      showMsg(isConfigured() ? '配置已保存，请登录或注册' : 'App ID 与 App Key 不能为空', !isConfigured());
      renderUI();
    };
    let mode = 'login';
    const tabLogin = document.getElementById('lpTabLogin'), tabReg = document.getElementById('lpTabReg');
    tabLogin.onclick = function () { mode = 'login'; tabLogin.classList.add('active'); tabReg.classList.remove('active'); };
    tabReg.onclick = function () { mode = 'reg'; tabReg.classList.add('active'); tabLogin.classList.remove('active'); };
    document.getElementById('lpAuthBtn').onclick = function () {
      const u = document.getElementById('lpUser').value.trim();
      const p = document.getElementById('lpPass').value;
      if (!u || !p) { showMsg('请填写用户名和密码', true); return; }
      showMsg(mode === 'login' ? '登录中…' : '注册中…');
      const fn = mode === 'login' ? login : register;
      fn(u, p).then(function () {
        showMsg('登录成功，正在拉取云端进度…');
        return syncNow();
      }).then(function (ok) {
        if (ok) showMsg('同步完成，进度已与云端合并');
        renderUI();
      }).catch(function (err) {
        showMsg(err.message || '操作失败', true);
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
    if (!fab || !statusEl) return;

    fab.className = isLoggedIn() ? 'online' : (state.status === 'error' ? 'error' : '');
    let text = '本地模式：进度仅保存在本机';
    if (!isConfigured()) text = '本地模式：填写 LeanCloud 凭证后开启云同步';
    else if (isLoggedIn()) {
      text = '已登录：' + state.session.username;
      if (state.lastSyncAt) text += ' · 上次同步 ' + new Date(state.lastSyncAt).toLocaleTimeString('zh-CN', { hour12: false });
      if (state.lastMessage && state.status !== 'synced') text += ' · ' + state.lastMessage;
    } else if (state.lastMessage) text = state.lastMessage;
    statusEl.textContent = text;
    statusEl.className = state.status === 'synced' ? 'synced' : (state.status === 'error' || state.status === 'offline' ? state.status : '');

    cfgBox.classList.toggle('hidden', isConfigured() && isLoggedIn());
    const appId = document.getElementById('lpAppId'), appKey = document.getElementById('lpAppKey'), server = document.getElementById('lpServer');
    if (appId && !appId.value) appId.value = state.config.appId || '';
    if (appKey && !appKey.value) appKey.value = state.config.appKey || '';
    if (server && !server.value) server.value = state.config.server || DEFAULT_CONFIG.server;
    authBox.classList.toggle('hidden', !isConfigured() || isLoggedIn());
    loginBox.classList.toggle('hidden', !isLoggedIn());
  }

  // ---------- 启动 ----------
  function boot() {
    ensureUI();
    renderUI();
    if (isConfigured() && isLoggedIn()) {
      // 页面打开即拉取云端；若合并改变了本地数据，重载一次让页面视图刷新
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
    register, login, logout, syncNow, pullAndMerge, pushLocal,
    fetchRemote, mergeStates, normalizeState,
    isConfigured, isLoggedIn
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
