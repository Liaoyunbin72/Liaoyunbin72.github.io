/* ============================================================
 * drill.js —— 学习平台「专项练习」模块
 * 覆盖四类学习行为：识记默写（语文/英语）、程序性计算与应用题（数学）、
 * 概念可视化（科学），并接入现有 AI 讲解与错题提示。
 * 由多个片段合并为单文件；挂载到各学科页的「专项练习」标签。
 * ============================================================ */
(function () {
  'use strict';
  var PATH = (location.pathname.split('/').pop() || '').toLowerCase();
  var SUBJECT = null;
  ['chinese', 'math', 'english', 'science'].forEach(function (s) {
    if (PATH.indexOf(s) === 0) SUBJECT = s;
  });
  if (!SUBJECT || window.__LP_DRILL__) return;
  window.__LP_DRILL__ = true;

  var SUBJECT_CN = { chinese: '语文', math: '数学', english: '英语', science: '科学' };

  // ---------- 基础工具 ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function rnd(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function trimNum(n) {
    var s = Number(n).toFixed(4);
    s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  function parseNum(v) {
    var s = String(v == null ? '' : v).replace(/[，,\s]/g, '').replace(/。/g, '.').trim();
    s = s.replace(/(厘米|分米|米|千米|平方厘米|平方分米|平方米|平方千米|立方米|立方分米|个|只|人|元|角|分|天|小时|分钟|秒|岁|棵|本|页|道|次|辆|张|件|千克|克|吨|升|毫升)$/g, '');
    if (s.indexOf('/') > 0) {
      var p = s.split('/');
      var a = parseNum(p[0]), b = parseNum(p[1]);
      if (!isNaN(a) && !isNaN(b) && b !== 0) return a / b;
      return NaN;
    }
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    return parseFloat(s);
  }
  function closeNum(a, b, eps) { return Math.abs(a - b) <= (eps || 1e-6); }

  // ---------- 本地持久化（专项练习独立存储，不动 PlatformStore 结构） ----------
  var DB_KEY = 'lp_drill_v1_' + SUBJECT;
  function loadDB() {
    try {
      var d = JSON.parse(localStorage.getItem(DB_KEY) || 'null');
      if (d && typeof d === 'object') { if (!d.drills) d.drills = {}; return d; }
    } catch (e) {}
    return { drills: {} };
  }
  var DB = loadDB();
  function saveDB() { try { localStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (e) {} }
  function drillDB(id) {
    if (!DB.drills[id]) DB.drills[id] = {};
    var d = DB.drills[id];
    if (!Array.isArray(d.wrongs)) d.wrongs = [];
    if (!d.stat) d.stat = { n: 0, ok: 0 };
    return d;
  }
  // 记录错题（按 keyField 去重累加）
  function addWrong(drillId, item, keyField) {
    keyField = keyField || 'k';
    var d = drillDB(drillId);
    var hit = null;
    for (var i = 0; i < d.wrongs.length; i++) {
      if (d.wrongs[i][keyField] === item[keyField]) { hit = d.wrongs[i]; break; }
    }
    if (hit) {
      hit.n = (hit.n || 1) + 1;
      hit.at = Date.now();
      for (var k in item) {
        if (Object.prototype.hasOwnProperty.call(item, k) && k !== 'n' && k !== 'at') hit[k] = item[k];
      }
    } else {
      var rec = {};
      for (var k2 in item) if (Object.prototype.hasOwnProperty.call(item, k2)) rec[k2] = item[k2];
      rec.n = 1; rec.at = Date.now();
      d.wrongs.unshift(rec);
    }
    if (d.wrongs.length > 80) d.wrongs.length = 80;
    saveDB();
  }
  function removeWrong(drillId, key, keyField) {
    keyField = keyField || 'k';
    var d = drillDB(drillId);
    var n = d.wrongs.length;
    d.wrongs = d.wrongs.filter(function (w) { return w[keyField] !== key; });
    if (d.wrongs.length !== n) saveDB();
  }
  function clearWrong(drillId) { var d = drillDB(drillId); d.wrongs = []; saveDB(); }
  function getWrongs(drillId) { return drillDB(drillId).wrongs; }
  function bumpStat(drillId, ok) {
    var d = drillDB(drillId);
    d.stat.n = (d.stat.n || 0) + 1;
    if (ok) d.stat.ok = (d.stat.ok || 0) + 1;
    saveDB();
  }

  // ---------- 语音（浏览器原生 TTS，失败静默不打扰） ----------
  var keepUtter = null;
  function speak(text, lang, rate) {
    try {
      if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return false;
      var synth = window.speechSynthesis;
      synth.cancel();
      var u = new SpeechSynthesisUtterance(String(text));
      u.lang = lang || 'zh-CN';
      u.rate = rate || 0.92;
      var vs = synth.getVoices() || [];
      var v = null;
      if (/^en/.test(u.lang)) {
        v = vs.filter(function (x) { return /^en[-_]?US/i.test(x.lang); })[0]
          || vs.filter(function (x) { return /^en/i.test(x.lang); })[0];
      } else {
        v = vs.filter(function (x) { return /zh[-_]?CN/i.test(x.lang); })[0]
          || vs.filter(function (x) { return /^zh/i.test(x.lang); })[0];
      }
      if (v) u.voice = v;
      keepUtter = u;
      synth.speak(u);
      return true;
    } catch (e) { return false; }
  }

  // ---------- AI 讲解（复用 PlatformCloud.aiExplain） ----------
  function askAI(subject, knowledge, question, rootCause) {
    if (window.PlatformCloud && window.PlatformCloud.aiExplain) {
      window.PlatformCloud.aiExplain({
        subject: subject,
        knowledge: knowledge || '',
        question: question || '',
        rootCause: rootCause || ''
      }, { subtitle: 'AI 老师针对这个易错点讲一讲，不复述答案' });
    } else {
      alert('AI 老师还没加载好，请刷新页面后再试');
    }
  }
  function aiBtn(drillId, key, subject, knowledge, question, rootCause) {
    return '<button type="button" class="dr-btn ghost sm" data-drai="' + esc(drillId) + '|' + encodeURIComponent(key) + '">✨ 讲讲为什么错</button>';
  }
  function bindAI(root, subject, lookup) {
    $$('[data-drai]', root).forEach(function (b) {
      b.onclick = function () {
        var parts = b.dataset.drai.split('|');
        var id = parts[0], key = decodeURIComponent(parts[1] || '');
        var info = lookup(id, key) || {};
        askAI(subject, info.knowledge || '', info.question || '', info.rootCause || '');
      };
    });
  }

  // ---------- 样式 ----------
  var STYLE_ID = 'lp-drill-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '#drill{padding-bottom:10px}',
      '.dr-nav{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}',
      '.dr-chip{border:1.5px solid var(--line);background:#fff;color:var(--sub);padding:8px 14px;border-radius:20px;font-size:13.5px;font-weight:700;cursor:pointer;transition:.15s;font-family:inherit}',
      '.dr-chip:hover{border-color:var(--p2)}',
      '.dr-chip.on{background:var(--p1);color:#fff;border-color:var(--p1)}',
      '.dr-card{background:var(--card);border-radius:18px;padding:20px;box-shadow:var(--shadow);margin-bottom:14px}',
      '.dr-top{display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;margin-bottom:10px}',
      '.dr-h{font-size:15px;font-weight:800}',
      '.dr-sub{font-size:12.5px;color:var(--sub);line-height:1.6}',
      '.dr-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
      '.dr-q{font-size:22px;font-weight:800;line-height:1.55;margin:14px 0 4px;word-break:break-word}',
      '.dr-q small{display:block;font-size:13px;font-weight:600;color:var(--sub);margin-top:6px}',
      '.dr-input{width:100%;font-size:19px;font-family:inherit;color:var(--ink);padding:11px 14px;border:2px solid var(--line);border-radius:12px;outline:none;background:#fff;letter-spacing:.5px}',
      '.dr-input:focus{border-color:var(--p2);box-shadow:0 0 0 3px rgba(120,110,255,.10)}',
      '.dr-input.ok{border-color:var(--ok);background:var(--okbg)}',
      '.dr-input.no{border-color:var(--no);background:var(--nobg)}',
      '.dr-btn{border:none;border-radius:12px;padding:10px 18px;font-size:14.5px;font-weight:800;cursor:pointer;background:var(--p1);color:#fff;font-family:inherit;transition:.15s}',
      '.dr-btn:hover{filter:brightness(1.06)}',
      '.dr-btn:active{transform:scale(.98)}',
      '.dr-btn.ghost{background:#fff;color:var(--p1);border:1.5px solid var(--line)}',
      '.dr-btn.ghost:hover{border-color:var(--p2)}',
      '.dr-btn.sm{padding:6px 12px;font-size:12.5px;border-radius:10px}',
      '.dr-btn:disabled{opacity:.45;cursor:default}',
      '.dr-bar{height:8px;background:#eaeaf5;border-radius:8px;overflow:hidden;margin:8px 0 12px}',
      '.dr-bar>i{display:block;height:100%;background:linear-gradient(90deg,var(--p1),var(--p2));border-radius:8px;transition:width .3s}',
      '.dr-meta{display:flex;gap:14px;flex-wrap:wrap;font-size:12.5px;color:var(--sub)}',
      '.dr-meta b{color:var(--ink);font-size:15px}',
      '.dr-feedback{margin-top:14px;border-radius:14px;padding:13px 15px;font-size:14px;line-height:1.7}',
      '.dr-feedback.ok{background:var(--okbg);color:#00795f;border:1px solid #b9ecd9}',
      '.dr-feedback.no{background:var(--nobg);color:#b3391f;border:1px solid #ffd4c7}',
      '.dr-feedback b.big{font-size:17px}',
      '.dr-feedback ol{margin:6px 0 0 20px;padding:0}',
      '.dr-feedback li{margin:3px 0}',
      '.dr-feedback .dr-expl{margin-top:8px;font-size:13px;color:#6b3f2a}',
      '.dr-chars{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0 4px}',
      '.dr-char{width:52px;height:52px;display:inline-flex;align-items:center;justify-content:center;font-size:26px;font-weight:800;border-radius:12px;border:2px solid var(--line);background:#fff}',
      '.dr-char.ok{border-color:var(--ok);background:var(--okbg);color:#00795f}',
      '.dr-char.no{border-color:var(--no);background:var(--nobg);color:#b3391f}',
      '.dr-char.empty{border-style:dashed;color:#c3c7d6}',
      '.dr-passage{font-size:19px;line-height:2.5;font-weight:700;margin:14px 0;word-break:break-word}',
      '.dr-blank{display:inline-block;border:none;border-bottom:2.5px solid var(--p2);background:#f7f8ff;border-radius:6px 6px 0 0;font-size:18px;font-family:inherit;font-weight:800;color:var(--ink);text-align:center;padding:4px 6px;outline:none;vertical-align:baseline}',
      '.dr-blank:focus{background:#eef1ff;border-bottom-color:var(--p1)}',
      '.dr-blank.ok{border-bottom-color:var(--ok);background:var(--okbg);color:#00795f}',
      '.dr-blank.no{border-bottom-color:var(--no);background:var(--nobg);color:#b3391f}',
      '.dr-wrong-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}',
      '.dr-wrong-item{background:#fff7f3;border:1px solid #ffd9cc;border-radius:12px;padding:10px 12px;font-size:13.5px;line-height:1.65}',
      '.dr-wrong-item b{color:#b3391f}',
      '.dr-wrong-item .dr-row{margin-top:6px}',
      '.dr-viz-wrap{display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start}',
      '.dr-viz-stage{flex:1;min-width:260px;background:#f8f9ff;border-radius:14px;padding:10px;text-align:center}',
      '.dr-viz-side{flex:1;min-width:220px}',
      '.dr-legend{display:flex;flex-direction:column;gap:6px;margin-top:8px;font-size:13px;color:var(--sub)}',
      '.dr-tag{display:inline-block;background:#eef1ff;color:var(--p1);border-radius:8px;padding:2px 9px;font-size:12px;font-weight:800}',
      '.dr-slider{width:100%;accent-color:var(--p1)}',
      '@keyframes lpO2{0%{transform:translateY(0);opacity:0}15%{opacity:.95}100%{transform:translateY(-72px);opacity:0}}',
      '.o2dot{animation:lpO2 2.6s linear infinite;transform-box:fill-box;transform-origin:center}',
      '.sv-btn{cursor:pointer}',
      '@media(max-width:640px){.dr-card{padding:15px}.dr-q{font-size:19px}.dr-char{width:44px;height:44px;font-size:22px}.dr-passage{font-size:17px;line-height:2.4}}'
    ].join('\n');
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = css;
    document.head.appendChild(st);
  }

  // ---------- 注册与挂载 ----------
  var DRILLS = [];
  var activeDrill = null;
  var cleanups = [];
  var collectors = [];
  function addCleanup(fn) {
    if (typeof fn !== 'function') return;
    if (collectors.length) collectors[collectors.length - 1].push(fn);
    else cleanups.push(fn);
  }
  function collectCleanups(fn) {
    var arr = [];
    collectors.push(arr);
    try { fn(); } finally { collectors.pop(); }
    return arr;
  }
  function runCleanups() { while (cleanups.length) { try { cleanups.pop()(); } catch (e) {} } }
  function register(subject, list) { if (subject === SUBJECT) DRILLS = list; }

  function renderNav() {
    var nav = document.getElementById('drNav');
    if (!nav) return;
    nav.innerHTML = DRILLS.map(function (d) {
      return '<button type="button" class="dr-chip' + (d.id === activeDrill ? ' on' : '') + '" data-dr="' + d.id + '">' + d.label + '</button>';
    }).join('');
    $$('.dr-chip', nav).forEach(function (b) {
      b.onclick = function () { switchDrill(b.dataset.dr); };
    });
  }
  function switchDrill(id) {
    activeDrill = id;
    runCleanups();
    renderNav();
    var body = document.getElementById('drBody');
    if (!body) return;
    body.innerHTML = '';
    var d = null;
    for (var i = 0; i < DRILLS.length; i++) if (DRILLS[i].id === id) d = DRILLS[i];
    if (d) d.render(body);
  }
  function mount() {
    injectStyle();
    var tabs = document.querySelector('.tabs');
    if (!tabs || !DRILLS.length) return;
    var tabsNav = tabs;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tab';
    btn.dataset.p = 'drill';
    btn.textContent = '🧩 专项练习';
    var first = tabs.querySelector('.tab');
    if (first && first.nextSibling) tabs.insertBefore(btn, first.nextSibling);
    else tabs.appendChild(btn);

    var anchor = document.getElementById('quiz') || document.querySelector('.panel');
    var panel = document.createElement('section');
    panel.className = 'panel';
    panel.id = 'drill';
    panel.innerHTML = '<div class="dr-nav" id="drNav"></div><div id="drBody"></div>';
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(panel, anchor.nextSibling);
    else document.querySelector('.wrap').appendChild(panel);

    btn.addEventListener('click', function () {
      $$('.tab').forEach(function (x) { x.classList.remove('on'); });
      btn.classList.add('on');
      $$('.panel').forEach(function (p) { p.classList.remove('on'); });
      panel.classList.add('on');
      if (!activeDrill) activeDrill = DRILLS[0].id;
      switchDrill(activeDrill);
      try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
    });
    // 点到其它标签页时停掉图形动画，避免空转
    tabsNav.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== tabsNav) { if (t.className && String(t.className).indexOf('tab') >= 0) break; t = t.parentNode; }
      if (t && t !== btn) runCleanups();
    });
    activeDrill = DRILLS[0].id;
    renderNav();
  }

  // 暴露给各模块片段（同一 IIFE 内共享）
  window.__LPDrillInternal = {
    register: register,
    addCleanup: addCleanup,
    switchDrill: switchDrill
  };
/* ---------- 语文：字词默写 + 必背默写 ---------- */
(function () {
  'use strict';

  // 统编版五年级上册各单元词语表（按单元分组）
  var ZH_WORDS = [
    // 第一单元 · 万物有情
    { u: 'u1', w: '白鹭', p: 'bái lù', tip: '“鹭”上面是“路”，下面是“鸟”，别写成“露”。' },
    { u: 'u1', w: '精巧', p: 'jīng qiǎo' },
    { u: 'u1', w: '配合', p: 'pèi hé' },
    { u: 'u1', w: '身段', p: 'shēn duàn' },
    { u: 'u1', w: '生硬', p: 'shēng yìng' },
    { u: 'u1', w: '寻常', p: 'xún cháng' },
    { u: 'u1', w: '韵味', p: 'yùn wèi' },
    { u: 'u1', w: '播种', p: 'bō zhǒng' },
    { u: 'u1', w: '浇水', p: 'jiāo shuǐ' },
    { u: 'u1', w: '吩咐', p: 'fēn fù', tip: '两个字都是“口字旁”，与说话有关。' },
    { u: 'u1', w: '榨油', p: 'zhà yóu', tip: '“榨”是木字旁，右边是“窄”。' },
    { u: 'u1', w: '爱慕', p: 'ài mù', tip: '“慕”下面是“心”的变体，别写成“小”。' },
    { u: 'u1', w: '体面', p: 'tǐ miàn' },
    { u: 'u1', w: '桂花', p: 'guì huā' },
    { u: 'u1', w: '糕饼', p: 'gāo bǐng', tip: '“糕”是米字旁，“饼”是食字旁。' },
    { u: 'u1', w: '邻居', p: 'lín jū' },
    { u: 'u1', w: '栖息', p: 'qī xī' },
    { u: 'u1', w: '境界', p: 'jìng jiè' },
    // 第二单元 · 阅读提速
    { u: 'u2', w: '汛期', p: 'xùn qī', tip: '“汛”是三点水，指江河涨水。' },
    { u: 'u2', w: '山洪', p: 'shān hóng' },
    { u: 'u2', w: '暴发', p: 'bào fā' },
    { u: 'u2', w: '间隔', p: 'jiān gé' },
    { u: 'u2', w: '唯独', p: 'wéi dú' },
    { u: 'u2', w: '懒惰', p: 'lǎn duò', tip: '“惰”是竖心旁。' },
    { u: 'u2', w: '稳定', p: 'wěn dìng' },
    { u: 'u2', w: '平衡', p: 'píng héng' },
    { u: 'u2', w: '协调', p: 'xié tiáo' },
    { u: 'u2', w: '示意', p: 'shì yì' },
    { u: 'u2', w: '召集', p: 'zhào jí' },
    { u: 'u2', w: '大臣', p: 'dà chén' },
    { u: 'u2', w: '商议', p: 'shāng yì' },
    { u: 'u2', w: '允诺', p: 'yǔn nuò', tip: '“诺”是言字旁。' },
    { u: 'u2', w: '典礼', p: 'diǎn lǐ' },
    { u: 'u2', w: '拒绝', p: 'jù jué' },
    { u: 'u2', w: '职位', p: 'zhí wèi' },
    { u: 'u2', w: '猎豹', p: 'liè bào' },
    { u: 'u2', w: '冠军', p: 'guàn jūn' },
    { u: 'u2', w: '俯冲', p: 'fǔ chōng' },
    { u: 'u2', w: '堡垒', p: 'bǎo lěi' },
    { u: 'u2', w: '妨碍', p: 'fáng ài', tip: '“妨”是女字旁。' },
    { u: 'u2', w: '隐蔽', p: 'yǐn bì', tip: '“蔽”是草字头。' },
    { u: 'u2', w: '侵略', p: 'qīn lüè' },
    // 第三单元 · 民间故事
    { u: 'u3', w: '酬谢', p: 'chóu xiè' },
    { u: 'u3', w: '珍宝', p: 'zhēn bǎo' },
    { u: 'u3', w: '叮嘱', p: 'dīng zhǔ', tip: '“嘱”是口字旁，与说话有关。' },
    { u: 'u3', w: '崩塌', p: 'bēng tā', tip: '“塌”是土字旁。' },
    { u: 'u3', w: '搬家', p: 'bān jiā' },
    { u: 'u3', w: '焦急', p: 'jiāo jí' },
    { u: 'u3', w: '催促', p: 'cuī cù', tip: '两个字都是单人旁。' },
    { u: 'u3', w: '迟延', p: 'chí yán' },
    { u: 'u3', w: '镇定', p: 'zhèn dìng' },
    { u: 'u3', w: '后悔', p: 'hòu huǐ' },
    { u: 'u3', w: '嫂子', p: 'sǎo zi' },
    { u: 'u3', w: '剩饭', p: 'shèng fàn' },
    { u: 'u3', w: '结婚', p: 'jié hūn', tip: '“婚”是女字旁。' },
    { u: 'u3', w: '稀罕', p: 'xī han' },
    { u: 'u3', w: '老鹰', p: 'lǎo yīng' },
    { u: 'u3', w: '仙鹤', p: 'xiān hè' },
    { u: 'u3', w: '发誓', p: 'fā shì' },
    { u: 'u3', w: '谎话', p: 'huǎng huà', tip: '“谎”是言字旁。' },
    // 第四单元 · 爱国情怀
    { u: 'u4', w: '祭拜', p: 'jì bài' },
    { u: 'u4', w: '乃翁', p: 'nǎi wēng' },
    { u: 'u4', w: '汴州', p: 'biàn zhōu' },
    { u: 'u4', w: '己亥', p: 'jǐ hài' },
    { u: 'u4', w: '抖擞', p: 'dǒu sǒu' },
    { u: 'u4', w: '潜龙', p: 'qián lóng' },
    { u: 'u4', w: '瑰宝', p: 'guī bǎo', tip: '“瑰”是王字旁。' },
    { u: 'u4', w: '灰烬', p: 'huī jìn', tip: '“烬”是火字旁。' },
    { u: 'u4', w: '估量', p: 'gū liang' },
    { u: 'u4', w: '损失', p: 'sǔn shī' },
    { u: 'u4', w: '殿堂', p: 'diàn táng' },
    { u: 'u4', w: '销毁', p: 'xiāo huǐ', tip: '“销”是金字旁。' },
    { u: 'u4', w: '举世闻名', p: 'jǔ shì wén míng' },
    { u: 'u4', w: '众星拱月', p: 'zhòng xīng gǒng yuè' },
    { u: 'u4', w: '玲珑剔透', p: 'líng lóng tī tòu' },
    { u: 'u4', w: '诗情画意', p: 'shī qíng huà yì' },
    { u: 'u4', w: '礁石', p: 'jiāo shí', tip: '“礁”是石字旁。' },
    { u: 'u4', w: '喉咙', p: 'hóu lóng', tip: '两个字都是口字旁。' },
    { u: 'u4', w: '凝视', p: 'níng shì' },
    { u: 'u4', w: '推辞', p: 'tuī cí' },
    // 第五单元 · 说明文
    { u: 'u5', w: '繁殖', p: 'fán zhí', tip: '“繁”下面是“糸”。' },
    { u: 'u5', w: '杀菌', p: 'shā jūn', tip: '“菌”是草字头。' },
    { u: 'u5', w: '治疗', p: 'zhì liáo' },
    { u: 'u5', w: '蔬菜', p: 'shū cài', tip: '“蔬”是草字头。' },
    { u: 'u5', w: '煤炭', p: 'méi tàn' },
    { u: 'u5', w: '寸草不生', p: 'cùn cǎo bù shēng' },
    { u: 'u5', w: '松鼠', p: 'sōng shǔ' },
    { u: 'u5', w: '驯良', p: 'xùn liáng', tip: '“驯”是马字旁。' },
    { u: 'u5', w: '矫健', p: 'jiǎo jiàn', tip: '“矫”是矢字旁。' },
    { u: 'u5', w: '机警', p: 'jī jǐng' },
    { u: 'u5', w: '玲珑', p: 'líng lóng' },
    { u: 'u5', w: '歇凉', p: 'xiē liáng' },
    { u: 'u5', w: '警觉', p: 'jǐng jué' },
    { u: 'u5', w: '狭窄', p: 'xiá zhǎi' },
    { u: 'u5', w: '勉强', p: 'miǎn qiǎng' },
    { u: 'u5', w: '处理', p: 'chǔ lǐ' },
    // 第六单元 · 舐犊情深
    { u: 'u6', w: '缝纫机', p: 'féng rèn jī' },
    { u: 'u6', w: '耽误', p: 'dān wu', tip: '“耽”是耳字旁。' },
    { u: 'u6', w: '忙碌', p: 'máng lù', tip: '“碌”是石字旁。' },
    { u: 'u6', w: '龟裂', p: 'jūn liè', tip: '“龟”在这里读 jūn，不读 guī。' },
    { u: 'u6', w: '震耳欲聋', p: 'zhèn ěr yù lóng' },
    { u: 'u6', w: '失魂落魄', p: 'shī hún luò pò' },
    { u: 'u6', w: '启迪', p: 'qǐ dí' },
    { u: 'u6', w: '节俭', p: 'jié jiǎn' },
    { u: 'u6', w: '客栈', p: 'kè zhàn' },
    { u: 'u6', w: '偏僻', p: 'piān pì' },
    { u: 'u6', w: '木屑', p: 'mù xiè' },
    { u: 'u6', w: '委屈', p: 'wěi qu' },
    { u: 'u6', w: '出嫁', p: 'chū jià' },
    { u: 'u6', w: '誊写', p: 'téng xiě', tip: '“誊”下面是“言”。' },
    { u: 'u6', w: '鼓励', p: 'gǔ lì' },
    { u: 'u6', w: '出版', p: 'chū bǎn' },
    { u: 'u6', w: '皱眉', p: 'zhòu méi' },
    { u: 'u6', w: '谨慎', p: 'jǐn shèn', tip: '“谨”是言字旁，“慎”是竖心旁。' },
    { u: 'u6', w: '迫不及待', p: 'pò bù jí dài' },
    // 第七单元 · 四季之美
    { u: 'u7', w: '黎明', p: 'lí míng', tip: '“黎”下面是“氺”，别写成“水”。' },
    { u: 'u7', w: '红晕', p: 'hóng yùn', tip: '“晕”是日字头。' },
    { u: 'u7', w: '漆黑', p: 'qī hēi' },
    { u: 'u7', w: '愈发', p: 'yù fā' },
    { u: 'u7', w: '心旷神怡', p: 'xīn kuàng shén yí' },
    { u: 'u7', w: '榕树', p: 'róng shù', tip: '“榕”是木字旁。' },
    { u: 'u7', w: '纠正', p: 'jiū zhèng' },
    { u: 'u7', w: '缝隙', p: 'fèng xì', tip: '“缝”是绞丝旁，“隙”是双耳旁。' },
    { u: 'u7', w: '照耀', p: 'zhào yào' },
    { u: 'u7', w: '颤动', p: 'chàn dòng' },
    { u: 'u7', w: '应接不暇', p: 'yìng jiē bù xiá' },
    { u: 'u7', w: '浣女', p: 'huàn nǚ' },
    { u: 'u7', w: '竹喧', p: 'zhú xuān' },
    { u: 'u7', w: '渔舟', p: 'yú zhōu' },
    { u: 'u7', w: '愁眠', p: 'chóu mián' },
    { u: 'u7', w: '姑苏', p: 'gū sū' },
    { u: 'u7', w: '榆关', p: 'yú guān' },
    { u: 'u7', w: '聒碎', p: 'guō suì', tip: '“聒”是耳字旁。' },
    // 第八单元 · 读书明智
    { u: 'u8', w: '不耻下问', p: 'bù chǐ xià wèn' },
    { u: 'u8', w: '诲人不倦', p: 'huì rén bù juàn', tip: '“诲”是言字旁。' },
    { u: 'u8', w: '所谓', p: 'suǒ wèi' },
    { u: 'u8', w: '漫浪', p: 'màn làng' },
    { u: 'u8', w: '一知半解', p: 'yī zhī bàn jiě' },
    { u: 'u8', w: '栩栩如生', p: 'xǔ xǔ rú shēng', tip: '“栩”是木字旁。' },
    { u: 'u8', w: '索然无味', p: 'suǒ rán wú wèi' },
    { u: 'u8', w: '无病呻吟', p: 'wú bìng shēn yín', tip: '“呻”“吟”都是口字旁。' },
    { u: 'u8', w: '津津有味', p: 'jīn jīn yǒu wèi' },
    { u: 'u8', w: '过瘾', p: 'guò yǐn' },
    { u: 'u8', w: '报偿', p: 'bào cháng' },
    { u: 'u8', w: '借鉴', p: 'jiè jiàn', tip: '“鉴”下面是“金”。' },
    { u: 'u8', w: '呕心沥血', p: 'ǒu xīn lì xuè', tip: '“沥”是三点水。' },
    { u: 'u8', w: '千篇一律', p: 'qiān piān yī lǜ' }
  ];
  var ZH_UNITS = [
    { id: 'all', name: '全部单元' }, { id: 'u1', name: '一·万物有情' }, { id: 'u2', name: '二·阅读提速' },
    { id: 'u3', name: '三·民间故事' }, { id: 'u4', name: '四·爱国情怀' }, { id: 'u5', name: '五·说明文' },
    { id: 'u6', name: '六·舐犊情深' }, { id: 'u7', name: '七·四季之美' }, { id: 'u8', name: '八·读书明智' }
  ];
  function zhUnitName(id) { for (var i = 0; i < ZH_UNITS.length; i++) if (ZH_UNITS[i].id === id) return ZH_UNITS[i].name; return ''; }

  // 必背课文 / 古诗（【】内为需要默写的空）
  var ZH_RECITE = [
    {
      id: 'shier', title: '示儿', from: '[宋] 陆游',
      text: '死去【元知】万事空，但悲不见【九州】同。王师北定中原日，家祭【无忘】告【乃翁】。'
    },
    {
      id: 'linandi', title: '题临安邸', from: '[宋] 林升',
      text: '山外青山楼外楼，西湖歌舞【几时休】？暖风【熏】得游人醉，直把杭州作【汴州】。'
    },
    {
      id: 'jihai', title: '己亥杂诗', from: '[清] 龚自珍',
      text: '九州生气【恃风雷】，万马齐【喑】究可哀。我劝天公重【抖擞】，不拘一格降【人才】。'
    },
    {
      id: 'shaonian', title: '少年中国说（节选）', from: '梁启超',
      text: '故今日之【责任】，不在他人，而全在我【少年】。少年智则【国智】，少年富则国富，少年强则【国强】，少年独立则国独立，少年自由则国自由，少年进步则国进步，少年胜于欧洲则国【胜于欧洲】，少年雄于地球则国雄于地球。'
    },
    {
      id: 'gujin', title: '古人谈读书（节选）', from: '《论语》',
      text: '敏而好学，不耻【下问】。知之为知之，不知为不知，是【知】也。默而识之，学而不【厌】，诲人不【倦】。'
    },
    {
      id: 'gujin2', title: '古人谈读书（朱熹·读书三到）', from: '朱熹',
      text: '余尝谓读书有三到，谓【心到】、眼到、口到。心不在此，则眼不看仔细，心眼既不专一，却只【漫浪】诵读，决不能记，记亦不能久也。三到之中，心到【最急】。心既到矣，眼口岂不到乎？'
    },
    {
      id: 'shaonian2', title: '少年中国说（第二段）', from: '梁启超',
      text: '红日初升，其道大光。河出【伏流】，一泻汪洋。潜龙腾渊，【鳞爪】飞扬。乳虎啸谷，百兽震惶。鹰隼试翼，风尘吸张。奇花初胎，矞矞皇皇。干将发硎，有作其芒。天戴其苍，地履其黄。纵有千古，横有八荒。前途似海，【来日方长】。美哉，我少年中国，与天不老！壮哉，我中国少年，与国【无疆】！'
    },
    {
      id: 'yongmei', title: '卜算子·咏梅', from: '毛泽东',
      text: '风雨送【春归】，飞雪迎春到。已是悬崖【百丈冰】，犹有花枝俏。俏也不争春，只把【春来报】。待到山花【烂漫时】，她在丛中笑。'
    },
    {
      id: 'shanju', title: '山居秋暝', from: '[唐] 王维',
      text: '空山新雨后，天气晚来秋。明月【松间照】，清泉【石上流】。竹喧归【浣女】，莲动下【渔舟】。随意【春芳歇】，王孙自可留。'
    },
    {
      id: 'fengqiao', title: '枫桥夜泊', from: '[唐] 张继',
      text: '月落乌啼【霜满天】，江枫渔火对愁眠。姑苏城外【寒山寺】，夜半钟声【到客船】。'
    },
    {
      id: 'zaochun', title: '早春呈水部张十八员外', from: '[唐] 韩愈',
      text: '天街小雨润如酥，草色遥看【近却无】。最是一年【春好处】，绝胜烟柳【满皇都】。'
    },
    {
      id: 'xishi', title: '日积月累·惜时名言', from: '葛洪 / 陶渊明 / 岳飞',
      text: '不饱食以终日，不弃功于【寸阴】。莫等闲，白了少年头，空悲切。盛年不重来，一日难【再晨】。及时当勉励，岁月不【待人】。'
    },
    {
      id: 'qinjian', title: '日积月累·勤俭名言', from: '《尚书》/ 魏征 / 司马光 / 朱用纯',
      text: '克勤于邦，克俭于家。居安思危，戒奢以俭。由俭入奢易，由奢入俭难。一粥一饭，当思【来处不易】；半丝半缕，恒念【物力维艰】。'
    }
  ];

  // ---------- 字词默写 ----------
  function renderDictation(box) {
    var unit = 'all';
    var round = null; // { items, idx, ok, wrongs, done }
    var lastAnswer = '';

    function filtered() {
      return ZH_WORDS.filter(function (w) { return unit === 'all' || w.u === unit; });
    }
    function setupHtml() {
      var wrongs = getWrongs('zh-dict');
      var pool = filtered();
      return '<div class="dr-card">'
        + '<div class="dr-h">✍️ 字词默写（听写流）</div>'
        + '<div class="dr-sub" style="margin-top:4px">看拼音、听读音 → 在方格里写出词语 → 逐字批改。写错的词会自动收进「错词本」，下次优先重练。<br>共 ' + ZH_WORDS.length + ' 个词语，当前范围 ' + pool.length + ' 个。</div>'
        + '<div class="dr-top" style="margin-top:14px"><div class="dr-row">' + ZH_UNITS.map(function (u) {
            return '<button type="button" class="dr-chip' + (unit === u.id ? ' on' : '') + '" data-u="' + u.id + '">' + u.name + '</button>';
          }).join('') + '</div></div>'
        + '<div class="dr-row" style="margin-top:6px">'
        + '<button type="button" class="dr-btn" id="zdStart">开始默写（10 个）</button>'
        + '<button type="button" class="dr-btn ghost" id="zdStartAll">本轮全练（' + Math.min(pool.length, 30) + ' 个）</button>'
        + '</div>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:14px"><b>📕 错词本（' + wrongs.length + '）</b>：'
            + wrongs.slice(0, 12).map(function (w) { return esc(w.w || w.k); }).join('、')
            + (wrongs.length > 12 ? ' …' : '')
            + '<div class="dr-row"><button type="button" class="dr-btn ghost sm" id="zdReview">🔁 重练错词（' + wrongs.length + '）</button><button type="button" class="dr-btn ghost sm" id="zdClear">清空错词本</button></div></div>' : '')
        + '</div>';
    }

    function renderSetup() {
      box.innerHTML = setupHtml();
      $$('[data-u]', box).forEach(function (b) {
        b.onclick = function () { unit = b.dataset.u; renderSetup(); };
      });
      var s = $('#zdStart', box), sa = $('#zdStartAll', box), rev = $('#zdReview', box), clr = $('#zdClear', box);
      if (s) s.onclick = function () { startRound(shuffle(filtered()).slice(0, 10)); };
      if (sa) sa.onclick = function () { startRound(shuffle(filtered()).slice(0, 30)); };
      if (rev) rev.onclick = function () {
        var ws = getWrongs('zh-dict').map(function (w) {
          return { w: w.w, p: w.p, u: w.u, tip: w.tip };
        }).filter(function (x) { return !!x.w; });
        if (ws.length) startRound(shuffle(ws));
      };
      if (clr) clr.onclick = function () { clearWrong('zh-dict'); renderSetup(); };
    }

    function startRound(items) {
      if (!items.length) return;
      round = { items: items, idx: 0, ok: 0, wrongs: [], answered: false };
      renderQuestion();
    }

    function charRow(answer, typed) {
      var a = String(answer || ''), t = String(typed || '').replace(/\s+/g, '');
      var html = '';
      for (var i = 0; i < a.length; i++) {
        var ok = t.charAt(i) === a.charAt(i);
        html += '<span class="dr-char ' + (ok ? 'ok' : 'no') + '">' + esc(a.charAt(i)) + '</span>';
      }
      return '<div class="dr-chars">' + html + '</div>';
    }

    function renderQuestion() {
      var it = round.items[round.idx];
      var total = round.items.length;
      round.answered = false;
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-top"><div class="dr-meta"><span>第 <b>' + (round.idx + 1) + '</b> / ' + total + ' 个</span><span>答对 <b style="color:var(--ok)">' + round.ok + '</b></span></div>'
        + '<button type="button" class="dr-btn ghost sm" id="zdQuit">退出本轮</button></div>'
        + '<div class="dr-bar"><i style="width:' + Math.round(round.idx / total * 100) + '%"></i></div>'
        + '<div class="dr-sub"><span class="dr-tag">' + esc(zhUnitName(it.u)) + '</span></div>'
        + '<div class="dr-q" style="font-size:26px;letter-spacing:2px">' + esc(it.p) + '</div>'
        + '<div class="dr-row" style="margin-bottom:10px">'
        + '<button type="button" class="dr-btn ghost sm" id="zdSpeak">🔊 听读音</button>'
        + '<button type="button" class="dr-btn ghost sm" id="zdHint">💡 提示（看释义）</button>'
        + '</div>'
        + '<input class="dr-input" id="zdInput" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="在这里写出词语..." maxlength="12">'
        + '<div class="dr-row" style="margin-top:12px">'
        + '<button type="button" class="dr-btn" id="zdSubmit">提交</button>'
        + '<button type="button" class="dr-btn ghost" id="zdSkip">不会，看答案</button>'
        + '</div>'
        + '<div id="zdFb"></div>'
        + '</div>';
      var inp = $('#zdInput', box);
      inp.focus();
      $('#zdSpeak', box).onclick = function () { speak(it.w, 'zh-CN', 0.78); };
      $('#zdHint', box).onclick = function () { alert('提示：' + it.w.length + ' 个字，第一个字是「' + it.w.charAt(0) + '」，本词读作 ' + it.p); };
      $('#zdQuit', box).onclick = function () { round = null; renderSetup(); };
      $('#zdSubmit', box).onclick = function () { submit(inp.value, false); };
      $('#zdSkip', box).onclick = function () { submit(inp.value, true); };
      inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(inp.value, false); } };
      try { speak(it.w, 'zh-CN', 0.78); } catch (e) {}
    }

    function submit(val, skipped) {
      if (!round || round.answered) return;
      var it = round.items[round.idx];
      var typed = String(val || '').replace(/\s+/g, '');
      var right = !skipped && typed === it.w;
      round.answered = true;
      var inp = $('#zdInput', box);
      if (inp) { inp.classList.add(right ? 'ok' : 'no'); inp.disabled = true; }
      var fb = $('#zdFb', box);
      if (right) {
        round.ok++;
        bumpStat('zh-dict', true);
        removeWrong('zh-dict', it.w, 'w');
        fb.innerHTML = '<div class="dr-feedback ok"><b class="big">✅ 写对了！</b>　「' + esc(it.w) + '」' + esc(it.p) + '</div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="zdNext">下一题 →</button></div>';
      } else {
        bumpStat('zh-dict', false);
        round.wrongs.push(it);
        addWrong('zh-dict', { w: it.w, p: it.p, u: it.u, tip: it.tip || '', k: it.w }, 'w');
        var why = it.tip || ('注意「' + it.w + '」的偏旁和笔画，先看清字形再下笔。');
        fb.innerHTML = '<div class="dr-feedback no">'
          + '<b class="big">' + (skipped ? '📖 这个字词要记住：' : '❌ 再看一眼正确写法：') + esc(it.w) + '</b> <span style="font-weight:600">' + esc(it.p) + '</span>'
          + (skipped ? '' : '<div style="margin:8px 0 0;font-size:12.5px;color:var(--sub)">你写的是：' + (typed ? esc(typed) : '（空）') + '</div>' + charRow(it.w, typed))
          + '<div class="dr-expl">💡 ' + esc(why) + '</div>'
          + '<div class="dr-row" style="margin-top:10px">'
          + '<button type="button" class="dr-btn ghost sm" id="zdAi">✨ 讲讲为什么错</button>'
          + '</div></div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="zdNext">下一题 →</button></div>';
        var ai = $('#zdAi', fb);
        if (ai) ai.onclick = function () {
          askAI('chinese', '字词书写 · ' + it.w, '默写词语「' + it.w + '」（' + it.p + '）', '字形易错：' + why);
        };
      }
      var next = $('#zdNext', fb);
      if (next) next.onclick = function () {
        round.idx++;
        if (round.idx >= round.items.length) renderDone(); else renderQuestion();
      };
      if (right) setTimeout(function () { var n = $('#zdNext', box); if (n && round && round.answered) n.click(); }, 900);
    }

    function renderDone() {
      var total = round.items.length;
      var rate = total ? Math.round(round.ok / total * 100) : 0;
      var wrongs = round.wrongs;
      box.innerHTML = '<div class="dr-card" style="text-align:center">'
        + '<div style="font-size:46px">' + (rate >= 90 ? '🎉' : rate >= 70 ? '👍' : '💪') + '</div>'
        + '<h3 style="margin:6px 0">本轮默写完成</h3>'
        + '<p style="color:var(--sub);font-size:14px">答对 <b style="color:var(--ok);font-size:20px">' + round.ok + '</b> / ' + total + ' 个　正确率 <b>' + rate + '%</b></p>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:12px;text-align:left"><b>📕 本轮错词（' + wrongs.length + '）</b><div style="margin-top:4px">' + wrongs.map(function (w) { return esc(w.w) + '（' + esc(w.p) + '）'; }).join('　') + '</div></div>' : '<p style="color:var(--ok);font-size:13px;margin-top:8px">全部写对，太棒了！</p>')
        + '<div class="dr-row" style="justify-content:center;margin-top:14px">'
        + (wrongs.length ? '<button type="button" class="dr-btn" id="zdAgainWrong">🔁 立刻重练错词</button>' : '')
        + '<button type="button" class="dr-btn ghost" id="zdAgain">再来一组</button>'
        + '<button type="button" class="dr-btn ghost" id="zdBack">返回设置</button>'
        + '</div></div>';
      var aw = $('#zdAgainWrong', box), ag = $('#zdAgain', box), bk = $('#zdBack', box);
      if (aw) aw.onclick = function () { startRound(shuffle(wrongs)); };
      if (ag) ag.onclick = function () { startRound(shuffle(filtered()).slice(0, Math.min(10, filtered().length))); };
      if (bk) bk.onclick = function () { renderSetup(); };
    }

    renderSetup();
  }

  // ---------- 必背默写（填空式） ----------
  function parsePassage(text) {
    var segs = [], re = /【([^】]+)】/g, last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) segs.push({ type: 't', v: text.slice(last, m.index) });
      segs.push({ type: 'b', v: m[1] });
      last = m.index + m[0].length;
    }
    if (last < text.length) segs.push({ type: 't', v: text.slice(last) });
    return segs;
  }
  function plainPassage(text) { return text.replace(/[【】]/g, ''); }

  function renderRecite(box) {
    var current = null; // { item, done }
    function listHtml() {
      var wrongs = getWrongs('zh-recite');
      var wrongIds = {};
      wrongs.forEach(function (w) { wrongIds[w.k] = true; });
      return '<div class="dr-card">'
        + '<div class="dr-h">📖 必背默写（填空式）</div>'
        + '<div class="dr-sub" style="margin-top:4px">把必背古诗、课文里的关键句挖空，写出空缺内容后逐空批改。比整篇默写门槛低，先补关键句，再连贯背诵。</div>'
        + '<div class="dr-grid" style="margin-top:14px">' + ZH_RECITE.map(function (r) {
            return '<button type="button" class="dr-card" data-rid="' + r.id + '" style="text-align:left;border:1.5px solid var(--line);cursor:pointer;box-shadow:none;margin:0;font-family:inherit;color:var(--ink)">'
              + '<div class="dr-h">' + esc(r.title) + (wrongIds[r.id] ? ' <span class="dr-tag" style="background:#fff0eb;color:#b3391f">待巩固</span>' : '') + '</div>'
              + '<div class="dr-sub" style="margin-top:4px">' + esc(r.from) + ' · ' + parsePassage(r.text).filter(function (s) { return s.type === 'b'; }).length + ' 个空</div>'
              + '</button>';
          }).join('') + '</div>'
        + (wrongs.length ? '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn ghost sm" id="zrWrongOnly">🔁 只看待巩固的（' + wrongs.length + '）</button></div>' : '')
        + '</div>';
    }
    function renderList(filterOnly) {
      current = null;
      var wrongIds = {};
      getWrongs('zh-recite').forEach(function (w) { wrongIds[w.k] = true; });
      box.innerHTML = listHtml();
      $$('[data-rid]', box).forEach(function (b) {
        if (filterOnly && !wrongIds[b.dataset.rid]) return;
        b.onclick = function () {
          var item = null;
          for (var i = 0; i < ZH_RECITE.length; i++) if (ZH_RECITE[i].id === b.dataset.rid) item = ZH_RECITE[i];
          if (item) renderOne(item);
        };
      });
      var wo = $('#zrWrongOnly', box);
      if (wo) wo.onclick = function () { renderList(true); };
    }

    function renderOne(item) {
      current = { item: item };
      var segs = parsePassage(item.text), bi = 0, html = '';
      segs.forEach(function (s) {
        if (s.type === 't') html += esc(s.v);
        else {
          var w = Math.max(58, s.v.length * 25 + 16);
          html += '<input class="dr-blank" data-bi="' + (bi++) + '" style="width:' + w + 'px" maxlength="' + (s.v.length + 2) + '" autocomplete="off" spellcheck="false" placeholder="？">';
        }
      });
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-row" style="justify-content:space-between"><div><div class="dr-h">📖 ' + esc(item.title) + '</div><div class="dr-sub">' + esc(item.from) + '</div></div>'
        + '<button type="button" class="dr-btn ghost sm" id="zrBack">← 换一篇</button></div>'
        + '<div class="dr-passage" id="zrPassage">' + html + '</div>'
        + '<div class="dr-row"><button type="button" class="dr-btn" id="zrCheck">提交批改</button>'
        + '<button type="button" class="dr-btn ghost" id="zrShow">不会，看原文</button></div>'
        + '<div id="zrFb"></div>'
        + '</div>';
      $('#zrBack', box).onclick = function () { renderList(); };
      var blanks = $$('.dr-blank', box);
      blanks[0].focus();
      $('#zrCheck', box).onclick = function () { check(false); };
      $('#zrShow', box).onclick = function () { check(true); };

      function check(reveal) {
        var ans = parsePassage(item.text).filter(function (s) { return s.type === 'b'; }).map(function (s) { return s.v; });
        var ok = 0, wrongList = [];
        blanks.forEach(function (inp, i) {
          var v = inp.value.replace(/\s+/g, '');
          var right = !reveal && v === ans[i];
          inp.classList.remove('ok', 'no');
          if (reveal) { inp.classList.add('no'); inp.value = ans[i]; }
          else if (right) { inp.classList.add('ok'); ok++; }
          else { inp.classList.add('no'); wrongList.push(i); }
          inp.disabled = true;
        });
        bumpStat('zh-recite', !reveal && !wrongList.length);
        if (!reveal && !wrongList.length) {
          removeWrong('zh-recite', item.id, 'k');
          $('#zrFb', box).innerHTML = '<div class="dr-feedback ok"><b class="big">✅ 全部填对！</b>　你已经把这篇文章的关键句背下来了。<div class="dr-row" style="margin-top:10px"><button type="button" class="dr-btn" id="zrAgain">再默一遍</button><button type="button" class="dr-btn ghost" id="zrNext">换一篇</button></div></div>';
        } else {
          if (!reveal) addWrong('zh-recite', { k: item.id, title: item.title, from: item.from, n: 1 }, 'k');
          var missing = ans.map(function (a, i) { return blanks[i].classList.contains('ok') ? null : ('第' + (i + 1) + '空：' + a); }).filter(Boolean).join('　');
          $('#zrFb', box).innerHTML = '<div class="dr-feedback no"><b>' + (reveal ? '📖 原文对照' : '❌ 还差几空：' + (blanks.length - ok) + ' / ' + blanks.length) + '</b>'
            + '<div style="margin-top:4px">' + esc(missing) + '</div>'
            + '<div class="dr-expl">原文：' + esc(plainPassage(item.text)) + '</div>'
            + '<div class="dr-row" style="margin-top:10px"><button type="button" class="dr-btn ghost sm" id="zrAi">✨ 讲讲这篇怎么背</button></div>'
            + '<div class="dr-row" style="margin-top:10px"><button type="button" class="dr-btn" id="zrAgain">再默一遍</button><button type="button" class="dr-btn ghost" id="zrNext">换一篇</button></div></div>';
          var ai = $('#zrAi', box);
          if (ai) ai.onclick = function () {
            askAI('chinese', item.title + '（必背）', '默写填空：' + item.title + '（' + item.from + '）', '记诵不牢，容易漏字或写错别字');
          };
        }
        $('#zrAgain', box).onclick = function () { renderOne(item); };
        var nx = $('#zrNext', box); if (nx) nx.onclick = function () { renderList(); };
      }
    }

    renderList();
  }

  register('chinese', [
    { id: 'zh-dict', label: '✍️ 字词默写', render: renderDictation },
    { id: 'zh-recite', label: '📖 必背默写', render: renderRecite }
  ]);
})();
/* ---------- 英语：单词听写 + 单词认读（遮罩自测） ---------- */
(function () {
  'use strict';

  // 沪教牛津版五年级上册各主题核心词
  var EN_WORDS = [
    { u: 'u1', en: 'weekend', zh: '周末' },
    { u: 'u1', en: 'jogging', zh: '慢跑' },
    { u: 'u1', en: 'fishing', zh: '钓鱼' },
    { u: 'u1', en: 'picnic', zh: '野餐' },
    { u: 'u1', en: 'chore', zh: '家务活' },
    { u: 'u1', en: 'warm', zh: '热身；温暖的', tip: 'warm up = 热身' },
    { u: 'u1', en: 'early', zh: '早的；早地' },
    { u: 'u1', en: 'gardening', zh: '园艺', tip: 'garden 去 e 加 ing' },
    { u: 'u1', en: 'story', zh: '故事' },
    { u: 'u1', en: 'basketball', zh: '篮球' },
    { u: 'u1', en: 'must', zh: '必须', tip: 'must + 动词原形' },
    { u: 'u1', en: 'weekend', zh: '周末' },
    { u: 'u2', en: 'exercise', zh: '锻炼；运动', tip: 'ex-er-cise，中间是 er' },
    { u: 'u2', en: 'healthy', zh: '健康的', tip: 'health + y，注意去 e 加 y' },
    { u: 'u2', en: 'vegetable', zh: '蔬菜', tip: 'veg-e-ta-ble，别漏中间的 ta' },
    { u: 'u2', en: 'water', zh: '水；喝水' },
    { u: 'u2', en: 'sleep', zh: '睡眠；睡觉', tip: 'sleep 8 hours a night' },
    { u: 'u2', en: 'junk', zh: '垃圾；无用的', tip: 'junk food 垃圾食品' },
    { u: 'u2', en: 'should', zh: '应该', tip: 'should + 动词原形' },
    { u: 'u2', en: 'doctor', zh: '医生' },
    { u: 'u2', en: 'milk', zh: '牛奶' },
    { u: 'u2', en: 'fruit', zh: '水果' },
    { u: 'u2', en: 'often', zh: '经常' },
    { u: 'u2', en: 'half', zh: '一半', tip: 'half an hour 半小时' },
    { u: 'u3', en: 'capital', zh: '首都' },
    { u: 'u3', en: 'Asia', zh: '亚洲', tip: '专有名词首字母大写' },
    { u: 'u3', en: 'Europe', zh: '欧洲', tip: '首字母大写' },
    { u: 'u3', en: 'country', zh: '国家', tip: '复数 countries，变 y 为 i 加 es' },
    { u: 'u3', en: 'tourist', zh: '游客' },
    { u: 'u3', en: 'visit', zh: '参观；拜访' },
    { u: 'u3', en: 'duck', zh: '鸭子', tip: 'Beijing roast duck 北京烤鸭' },
    { u: 'u3', en: 'north', zh: '北方；北', tip: 'north / south / east / west' },
    { u: 'u3', en: 'south', zh: '南方；南' },
    { u: 'u3', en: 'east', zh: '东方；东' },
    { u: 'u3', en: 'west', zh: '西方；西' },
    { u: 'u4', en: 'train', zh: '火车', tip: 'by train 乘火车，中间不加 the' },
    { u: 'u4', en: 'cave', zh: '洞穴' },
    { u: 'u4', en: 'waterfall', zh: '瀑布', tip: 'water + fall 合成词' },
    { u: 'u4', en: 'pagoda', zh: '塔' },
    { u: 'u4', en: 'mountain', zh: '山', tip: 'moun-tain，末尾的 ain' },
    { u: 'u4', en: 'hotel', zh: '酒店' },
    { u: 'u4', en: 'holiday', zh: '假期' },
    { u: 'u4', en: 'will', zh: '将要；会', tip: 'will + 动词原形' },
    { u: 'u4', en: 'stay', zh: '停留；住' },
    { u: 'u4', en: 'about', zh: '大约；关于' },
    { u: 'u4', en: 'hour', zh: '小时', tip: 'h 不发音，an hour' },
    { u: 'u5', en: 'living', zh: '活着的；生物', tip: 'living thing 生物' },
    { u: 'u5', en: 'grow', zh: '生长；种植' },
    { u: 'u5', en: 'change', zh: '变化；改变' },
    { u: 'u5', en: 'plant', zh: '植物；种植' },
    { u: 'u5', en: 'sunlight', zh: '阳光', tip: 'sun + light 合成词' },
    { u: 'u5', en: 'air', zh: '空气' },
    { u: 'u5', en: 'move', zh: '移动' },
    { u: 'u5', en: 'need', zh: '需要' },
    { u: 'u5', en: 'food', zh: '食物' },
    { u: 'u5', en: 'animal', zh: '动物' },
    { u: 'u6', en: 'natural', zh: '自然的', tip: 'nature 去 e 加 al' },
    { u: 'u6', en: 'resource', zh: '资源', tip: 'natural resources 自然资源' },
    { u: 'u6', en: 'rubbish', zh: '垃圾' },
    { u: 'u6', en: 'recycle', zh: '回收利用', tip: 're + cycle' },
    { u: 'u6', en: 'reduce', zh: '减少' },
    { u: 'u6', en: 'smoke', zh: '烟；吸烟' },
    { u: 'u6', en: 'dirty', zh: '脏的' },
    { u: 'u6', en: 'sick', zh: '生病的' },
    { u: 'u6', en: 'tree', zh: '树', tip: 'plant trees 植树' },
    { u: 'u6', en: 'ground', zh: '地面' },
    { u: 'u6', en: 'away', zh: '离开；掉' },
    { u: 'u7', en: 'festival', zh: '节日' },
    { u: 'u7', en: 'lantern', zh: '灯笼', tip: 'Lantern Festival 元宵节' },
    { u: 'u7', en: 'dragon', zh: '龙', tip: 'dragon boat race 龙舟赛' },
    { u: 'u7', en: 'race', zh: '比赛' },
    { u: 'u7', en: 'mooncake', zh: '月饼', tip: 'moon + cake 合成词，常用复数 mooncakes' },
    { u: 'u7', en: 'relative', zh: '亲戚' },
    { u: 'u7', en: 'meal', zh: '一餐；一顿饭' },
    { u: 'u7', en: 'gift', zh: '礼物' },
    { u: 'u7', en: 'stocking', zh: '长袜' },
    { u: 'u7', en: 'Christmas', zh: '圣诞节', tip: '首字母大写，ch 读 /k/' },
    { u: 'u7', en: 'spring', zh: '春天', tip: 'Spring Festival 春节，首字母大写' },
    { u: 'u7', en: 'autumn', zh: '秋天' },
    { u: 'u8', en: 'concert', zh: '音乐会', tip: 'con-cert' },
    { u: 'u8', en: 'guitar', zh: '吉他', tip: 'play the guitar 弹吉他' },
    { u: 'u8', en: 'drums', zh: '鼓', tip: '常用复数 play the drums' },
    { u: 'u8', en: 'piano', zh: '钢琴', tip: 'play the piano' },
    { u: 'u8', en: 'music', zh: '音乐' },
    { u: 'u8', en: 'sing', zh: '唱歌' },
    { u: 'u8', en: 'dance', zh: '跳舞' },
    { u: 'u8', en: 'listen', zh: '听', tip: 'listen to + 宾语' },
    { u: 'u8', en: 'sound', zh: '声音；听起来' },
    { u: 'u8', en: 'wonderful', zh: '极好的' },
    { u: 'u8', en: 'voice', zh: '嗓音' }
  ];
  // 去重（weekend 出现两次）
  EN_WORDS = (function () {
    var seen = {}, out = [];
    EN_WORDS.forEach(function (w) { if (!seen[w.en.toLowerCase()]) { seen[w.en.toLowerCase()] = 1; out.push(w); } });
    return out;
  })();
  var EN_UNITS = [
    { id: 'all', name: '全部主题' }, { id: 'u1', name: '一·周末计划' }, { id: 'u2', name: '二·健康习惯' },
    { id: 'u3', name: '三·世界各国' }, { id: 'u4', name: '四·假期计划' }, { id: 'u5', name: '五·生物非生物' },
    { id: 'u6', name: '六·保护地球' }, { id: 'u7', name: '七·节日庆祝' }, { id: 'u8', name: '八·音乐感受' }
  ];
  function enUnitName(id) { for (var i = 0; i < EN_UNITS.length; i++) if (EN_UNITS[i].id === id) return EN_UNITS[i].name; return ''; }

  // ---------- 单词听写（拼写） ----------
  function renderSpell(box) {
    var unit = 'all', round = null;

    function filtered() { return EN_WORDS.filter(function (w) { return unit === 'all' || w.u === unit; }); }
    function renderSetup() {
      var wrongs = getWrongs('en-spell');
      var pool = filtered();
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-h">🔤 单词听写（拼写）</div>'
        + '<div class="dr-sub" style="margin-top:4px">看中文意思、听发音 → 写出英文单词 → 自动批改。拼错的词进「错词本」，下次优先重练。<br>共 ' + EN_WORDS.length + ' 个词，当前范围 ' + pool.length + ' 个。</div>'
        + '<div class="dr-top" style="margin-top:14px"><div class="dr-row">' + EN_UNITS.map(function (u) {
            return '<button type="button" class="dr-chip' + (unit === u.id ? ' on' : '') + '" data-u="' + u.id + '">' + u.name + '</button>';
          }).join('') + '</div></div>'
        + '<div class="dr-row">'
        + '<button type="button" class="dr-btn" id="esStart">开始听写（10 个）</button>'
        + '<button type="button" class="dr-btn ghost" id="esStartAll">本轮全练（' + Math.min(pool.length, 20) + ' 个）</button>'
        + '</div>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:14px"><b>📕 错词本（' + wrongs.length + '）</b>：'
            + wrongs.slice(0, 12).map(function (w) { return esc(w.en || w.k); }).join('、') + (wrongs.length > 12 ? ' …' : '')
            + '<div class="dr-row"><button type="button" class="dr-btn ghost sm" id="esReview">🔁 重练错词（' + wrongs.length + '）</button><button type="button" class="dr-btn ghost sm" id="esClear">清空错词本</button></div></div>' : '')
        + '</div>';
      $$('[data-u]', box).forEach(function (b) { b.onclick = function () { unit = b.dataset.u; renderSetup(); }; });
      $('#esStart', box).onclick = function () { start(shuffle(filtered()).slice(0, 10)); };
      $('#esStartAll', box).onclick = function () { start(shuffle(filtered()).slice(0, 20)); };
      var rv = $('#esReview', box);
      if (rv) rv.onclick = function () {
        var ws = getWrongs('en-spell').filter(function (w) { return w.en; });
        if (ws.length) start(shuffle(ws));
      };
      var cl = $('#esClear', box);
      if (cl) cl.onclick = function () { clearWrong('en-spell'); renderSetup(); };
    }
    function start(items) { if (!items.length) return; round = { items: items, idx: 0, ok: 0, wrongs: [], answered: false }; renderQ(); }

    function renderQ() {
      var it = round.items[round.idx], total = round.items.length;
      round.answered = false;
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-top"><div class="dr-meta"><span>第 <b>' + (round.idx + 1) + '</b> / ' + total + ' 个</span><span>答对 <b style="color:var(--ok)">' + round.ok + '</b></span></div>'
        + '<button type="button" class="dr-btn ghost sm" id="esQuit">退出本轮</button></div>'
        + '<div class="dr-bar"><i style="width:' + Math.round(round.idx / total * 100) + '%"></i></div>'
        + '<div class="dr-sub"><span class="dr-tag">' + esc(enUnitName(it.u)) + '</span></div>'
        + '<div class="dr-q">中文意思：<span style="color:var(--p1)">' + esc(it.zh) + '</span><small>写出对应的英文单词</small></div>'
        + '<div class="dr-row" style="margin-bottom:10px">'
        + '<button type="button" class="dr-btn ghost sm" id="esSpeak">🔊 听发音</button>'
        + '<button type="button" class="dr-btn ghost sm" id="esHint">💡 提示（首字母 + 长度）</button>'
        + '</div>'
        + '<input class="dr-input" id="esInput" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="在这里拼写英文单词..." maxlength="24">'
        + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="esSubmit">提交</button>'
        + '<button type="button" class="dr-btn ghost" id="esSkip">不会，看答案</button></div>'
        + '<div id="esFb"></div>'
        + '</div>';
      var inp = $('#esInput', box);
      inp.focus();
      $('#esSpeak', box).onclick = function () { speak(it.en, 'en-US', 0.8); };
      $('#esHint', box).onclick = function () { alert('提示：' + it.en.length + ' 个字母，以「' + it.en.charAt(0) + '」开头。'); };
      $('#esQuit', box).onclick = function () { round = null; renderSetup(); };
      $('#esSubmit', box).onclick = function () { submit(inp.value, false); };
      $('#esSkip', box).onclick = function () { submit(inp.value, true); };
      inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(inp.value, false); } };
      try { speak(it.en, 'en-US', 0.8); } catch (e) {}
    }

    function submit(val, skipped) {
      if (!round || round.answered) return;
      var it = round.items[round.idx];
      var typed = String(val || '').trim();
      var right = !skipped && typed.toLowerCase() === it.en.toLowerCase();
      round.answered = true;
      var inp = $('#esInput', box);
      if (inp) { inp.classList.add(right ? 'ok' : 'no'); inp.disabled = true; }
      var fb = $('#esFb', box);
      if (right) {
        round.ok++;
        bumpStat('en-spell', true);
        removeWrong('en-spell', it.en, 'en');
        fb.innerHTML = '<div class="dr-feedback ok"><b class="big">✅ 拼对了！</b>　' + esc(it.en) + ' = ' + esc(it.zh) + '</div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="esNext">下一题 →</button></div>';
      } else {
        bumpStat('en-spell', false);
        round.wrongs.push(it);
        addWrong('en-spell', { en: it.en, zh: it.zh, u: it.u, tip: it.tip || '', k: it.en }, 'en');
        fb.innerHTML = '<div class="dr-feedback no">'
          + '<b class="big">' + (skipped ? '📖 正确答案：' : '❌ 正确拼写：') + esc(it.en) + '</b>　<span style="font-weight:600">' + esc(it.zh) + '</span>'
          + (skipped ? '' : '<div style="margin:6px 0 0;font-size:13px">你写的是：<b>' + (typed ? esc(typed) : '（空）') + '</b></div>')
          + (it.tip ? '<div class="dr-expl">💡 ' + esc(it.tip) + '</div>' : '')
          + '<div class="dr-row" style="margin-top:10px">'
          + '<button type="button" class="dr-btn ghost sm" id="esAi">✨ 讲讲为什么错</button>'
          + '<button type="button" class="dr-btn ghost sm" id="esSpeak2">🔊 再听一遍</button>'
          + '</div></div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="esNext">下一题 →</button></div>';
        var ai = $('#esAi', fb);
        if (ai) ai.onclick = function () { askAI('english', '单词拼写 · ' + it.en, '听写单词「' + it.zh + '」→ ' + it.en, '拼写易错：' + (it.tip || '注意字母顺序和发音对应关系')); };
        var sp2 = $('#esSpeak2', fb); if (sp2) sp2.onclick = function () { speak(it.en, 'en-US', 0.78); };
      }
      $('#esNext', fb).onclick = function () { round.idx++; if (round.idx >= round.items.length) renderDone(); else renderQ(); };
      if (right) setTimeout(function () { var n = $('#esNext', box); if (n && round && round.answered) n.click(); }, 900);
    }

    function renderDone() {
      var total = round.items.length, rate = total ? Math.round(round.ok / total * 100) : 0, wrongs = round.wrongs;
      box.innerHTML = '<div class="dr-card" style="text-align:center">'
        + '<div style="font-size:46px">' + (rate >= 90 ? '🎉' : rate >= 70 ? '👍' : '💪') + '</div>'
        + '<h3 style="margin:6px 0">本轮听写完成</h3>'
        + '<p style="color:var(--sub);font-size:14px">拼对 <b style="color:var(--ok);font-size:20px">' + round.ok + '</b> / ' + total + ' 个　正确率 <b>' + rate + '%</b></p>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:12px;text-align:left"><b>📕 本轮错词（' + wrongs.length + '）</b><div style="margin-top:4px">' + wrongs.map(function (w) { return esc(w.en) + '（' + esc(w.zh) + '）'; }).join('　') + '</div></div>' : '<p style="color:var(--ok);font-size:13px;margin-top:8px">全部拼对，太棒了！</p>')
        + '<div class="dr-row" style="justify-content:center;margin-top:14px">'
        + (wrongs.length ? '<button type="button" class="dr-btn" id="esAgainWrong">🔁 立刻重练错词</button>' : '')
        + '<button type="button" class="dr-btn ghost" id="esAgain">再来一组</button>'
        + '<button type="button" class="dr-btn ghost" id="esBack">返回设置</button>'
        + '</div></div>';
      var aw = $('#esAgainWrong', box);
      if (aw) aw.onclick = function () { start(shuffle(wrongs)); };
      $('#esAgain', box).onclick = function () { start(shuffle(filtered()).slice(0, Math.min(10, filtered().length))); };
      $('#esBack', box).onclick = function () { renderSetup(); };
    }

    renderSetup();
  }

  // ---------- 单词认读（遮罩自测） ----------
  function renderRead(box) {
    var unit = 'all', dir = 'en2zh', deck = null, idx = 0, flipped = false, known = 0;

    function filtered() { return EN_WORDS.filter(function (w) { return unit === 'all' || w.u === unit; }); }
    function renderSetup() {
      var pool = filtered();
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-h">🃏 单词认读（遮罩自测）</div>'
        + '<div class="dr-sub" style="margin-top:4px">选方向 → 卡片只给一面，先自己回忆，再点卡片核对。不会的词会自动排回队尾，多滚几遍就记住了。</div>'
        + '<div class="dr-top" style="margin-top:14px"><div class="dr-row">' + EN_UNITS.map(function (u) {
            return '<button type="button" class="dr-chip' + (unit === u.id ? ' on' : '') + '" data-u="' + u.id + '">' + u.name + '</button>';
          }).join('') + '</div></div>'
        + '<div class="dr-row" style="margin-top:4px">'
        + '<button type="button" class="dr-chip' + (dir === 'en2zh' ? ' on' : '') + '" data-d="en2zh">看英文 → 说中文</button>'
        + '<button type="button" class="dr-chip' + (dir === 'zh2en' ? ' on' : '') + '" data-d="zh2en">看中文 → 拼英文</button>'
        + '</div>'
        + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="erStart">开始自测（' + Math.min(pool.length, 20) + ' 个）</button></div>'
        + '<div class="dr-sub" style="margin-top:8px">当前范围 ' + pool.length + ' 个词；每轮最多取 20 个，不会的词会排回队尾。</div>'
        + '</div>';
      $$('[data-u]', box).forEach(function (b) { b.onclick = function () { unit = b.dataset.u; renderSetup(); }; });
      $$('[data-d]', box).forEach(function (b) { b.onclick = function () { dir = b.dataset.d; renderSetup(); }; });
      $('#erStart', box).onclick = function () {
        deck = shuffle(filtered()).slice(0, 20);
        if (!deck.length) return;
        idx = 0; known = 0; flipped = false; renderCard();
      };
    }

    function renderCard() {
      if (idx >= deck.length) return renderDone();
      var w = deck[idx];
      var front = dir === 'en2zh' ? w.en : w.zh;
      var back = dir === 'en2zh' ? w.zh : w.en;
      flipped = false;
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-top"><div class="dr-meta"><span>还剩 <b>' + (deck.length - idx) + '</b> 个</span><span>已掌握 <b style="color:var(--ok)">' + known + '</b></span></div>'
        + '<button type="button" class="dr-btn ghost sm" id="erQuit">结束自测</button></div>'
        + '<div class="dr-bar"><i style="width:' + Math.round(idx / deck.length * 100) + '%"></i></div>'
        + '<div class="dr-sub"><span class="dr-tag">' + esc(enUnitName(w.u)) + '</span> · 点击卡片翻面核对</div>'
        + '<div id="erCard" style="margin-top:12px;background:#f7f9ff;border:1.5px solid var(--line);border-radius:16px;padding:26px 16px;text-align:center;cursor:pointer;min-height:150px;display:flex;flex-direction:column;align-items:center;justify-content:center">'
        + '<div style="font-size:30px;font-weight:800;letter-spacing:.5px;word-break:break-word">' + esc(front) + '</div>'
        + '<div id="erBack" style="font-size:15px;color:var(--sub);margin-top:14px;font-weight:700">👆 先自己回忆，再点这里看答案</div>'
        + '</div>'
        + '<div class="dr-row" style="justify-content:center;margin-top:14px">'
        + '<button type="button" class="dr-btn ghost" id="erSpeak">🔊 听发音</button>'
        + '<button type="button" class="dr-btn" id="erKnow" style="display:none">✅ 记住了</button>'
        + '<button type="button" class="dr-btn ghost" id="erAgain" style="display:none">🔁 不太熟，再来</button>'
        + '</div></div>';
      var card = $('#erCard', box);
      card.onclick = function () {
        if (flipped) return;
        flipped = true;
        $('#erBack', box).innerHTML = '<span style="font-size:22px;color:var(--p1);font-weight:800">' + esc(back) + '</span>';
        $('#erKnow', box).style.display = '';
        $('#erAgain', box).style.display = '';
        speak(w.en, 'en-US', 0.8);
      };
      $('#erSpeak', box).onclick = function (e) { e.stopPropagation(); speak(w.en, 'en-US', 0.8); };
      $('#erQuit', box).onclick = function () { deck = null; renderSetup(); };
      $('#erKnow', box).onclick = function () { known++; bumpStat('en-read', true); idx++; renderCard(); };
      $('#erAgain', box).onclick = function () { bumpStat('en-read', false); deck.push(deck.splice(idx, 1)[0]); renderCard(); };
    }

    function renderDone() {
      box.innerHTML = '<div class="dr-card" style="text-align:center">'
        + '<div style="font-size:46px">🎉</div><h3 style="margin:6px 0">这轮词都过了一遍</h3>'
        + '<p style="color:var(--sub);font-size:14px">共 <b>' + deck.length + '</b> 个词，闯过 ' + known + ' 次识别</p>'
        + '<div class="dr-row" style="justify-content:center;margin-top:14px"><button type="button" class="dr-btn" id="erRestart">再测一轮</button><button type="button" class="dr-btn ghost" id="erSetup2">换个范围</button></div></div>';
      $('#erRestart', box).onclick = function () { deck = shuffle(filtered()).slice(0, 20); idx = 0; known = 0; renderCard(); };
      $('#erSetup2', box).onclick = function () { renderSetup(); };
    }

    renderSetup();
  }

  register('english', [
    { id: 'en-spell', label: '🔤 单词听写', render: renderSpell },
    { id: 'en-read', label: '🃏 单词认读', render: renderRead }
  ]);
})();
/* ---------- 数学：参数化计算练习 + 应用题生成 ---------- */
(function () {
  'use strict';

  function fmt(n) { return trimNum(n); }
  function gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { var t = a % b; a = b; b = t; } return a || 1; }
  function lcm(a, b) { return a * b / gcd(a, b); }

  // ================= 计算题生成器 =================
  // 每个生成器返回 { q, ans(数值), ansText(展示), steps:[], kn, err }
  var CALC_GENS = {
    'dec-add': function () {
      var sub = Math.random() < 0.5;
      var a10 = rnd(25, 98);
      var b10 = rnd(12, a10 - 5);
      var a = a10 / 10, b = b10 / 10;
      if (sub) {
        return {
          q: fmt(a) + ' - ' + fmt(b) + ' = ?',
          ans: Math.round((a - b) * 10) / 10,
          steps: ['列竖式时先把小数点对齐（也就是相同数位对齐）', '从最低位（百分位）算起，不够减向前一位借 1 当 10', '得数的小数点要和被除数的小数点对齐：' + fmt(a) + ' - ' + fmt(b) + ' = ' + fmt(a - b)],
          kn: '小数减法', err: '小数点没对齐，或退位后忘记减 1'
        };
      }
      return {
        q: fmt(a) + ' + ' + fmt(b) + ' = ?',
        ans: Math.round((a + b) * 10) / 10,
        steps: ['列竖式时先把小数点对齐（相同数位对齐）', '从最低位算起，满十向前一位进 1', '得数的小数点与加数的小数点对齐：' + fmt(a) + ' + ' + fmt(b) + ' = ' + fmt(a + b)],
        kn: '小数加法', err: '小数点没对齐，或进位后忘记加上进位的 1'
      };
    },
    'dec-mul': function () {
      if (Math.random() < 0.5) {
        var aInt = rnd(12, 98), b = rnd(2, 9);
        var a = aInt / 10, ans = aInt * b / 10;
        return {
          q: fmt(a) + ' × ' + b + ' = ?',
          ans: Math.round(ans * 100) / 100,
          steps: ['先按整数乘法算：' + aInt + ' × ' + b + ' = ' + (aInt * b), '因数 ' + fmt(a) + ' 有 1 位小数，积也要有 1 位小数', '从积的右边起数出 1 位点上小数点：' + fmt(a) + ' × ' + b + ' = ' + fmt(ans)],
          kn: '小数乘整数', err: '点小数点时数错位数，或末尾的 0 没有化简'
        };
      }
      var aI = rnd(11, 49), bI = rnd(11, 49);
      var A = aI / 10, B = bI / 10, prod = aI * bI / 100;
      return {
        q: fmt(A) + ' × ' + fmt(B) + ' = ?',
        ans: Math.round(prod * 1000) / 1000,
        steps: ['先按整数乘法算：' + aI + ' × ' + bI + ' = ' + (aI * bI), '两个因数一共有 2 位小数，积也有 2 位小数', '从积的右边起数出 2 位点上小数点：' + fmt(A) + ' × ' + fmt(B) + ' = ' + fmt(prod)],
        kn: '小数乘小数', err: '积的小数位数算错（应等于两个因数小数位数之和）'
      };
    },
    'dec-div': function () {
      if (Math.random() < 0.5) {
        var qInt = rnd(12, 96), d = rnd(2, 9);
        var divd = qInt * d / 10, q = qInt / 10;
        return {
          q: fmt(divd) + ' ÷ ' + d + ' = ?',
          ans: Math.round(q * 100) / 100,
          steps: ['按整数除法的方法去除，商的小数点要和被除数的小数点对齐', '整数部分不够除，商的个位写 0，点上小数点再继续除', fmt(divd) + ' ÷ ' + d + ' = ' + fmt(q)],
          kn: '小数除以整数', err: '商的小数点忘了和被除数的小数点对齐'
        };
      }
      var dInt = rnd(11, 25), q2 = rnd(2, 9);
      var divdInt = dInt * q2;
      var D = dInt / 10, DD = divdInt / 10;
      return {
        q: fmt(DD) + ' ÷ ' + fmt(D) + ' = ?',
        ans: q2,
        steps: ['除数 ' + fmt(D) + ' 的小数点向右移 1 位变成 ' + dInt, '被除数 ' + fmt(DD) + ' 也同时扩大 10 倍变成 ' + divdInt + '（商不变）', divdInt + ' ÷ ' + dInt + ' = ' + q2],
        kn: '小数除以小数', err: '只移动了除数的小数点，忘了被除数也要同样移动'
      };
    },
    'eq': function () {
      var v = rnd(0, 5), x, a, b, c, q, steps;
      if (v === 0) {
        x = rnd(8, 40); a = rnd(5, 30); b = x + a;
        q = 'x + ' + a + ' = ' + b; steps = ['方程两边同时减去 ' + a + '：x = ' + b + ' - ' + a, 'x = ' + x];
      } else if (v === 1) {
        x = rnd(10, 45); a = rnd(5, 25); b = x - a;
        q = 'x - ' + a + ' = ' + b; steps = ['方程两边同时加上 ' + a + '：x = ' + b + ' + ' + a, 'x = ' + x];
      } else if (v === 2) {
        a = rnd(2, 9); x = rnd(3, 15); b = a * x;
        q = a + 'x = ' + b; steps = ['方程两边同时除以 ' + a + '：x = ' + b + ' ÷ ' + a, 'x = ' + x];
      } else if (v === 3) {
        a = rnd(2, 9); x = rnd(4, 20); b = x / a; if (b !== Math.floor(b)) { b = Math.floor(b); x = a * b; }
        q = 'x ÷ ' + a + ' = ' + b; steps = ['方程两边同时乘 ' + a + '：x = ' + b + ' × ' + a, 'x = ' + x];
      } else if (v === 4) {
        a = rnd(2, 9); x = rnd(3, 12); b = rnd(3, 25); c = a * x + b;
        q = a + 'x + ' + b + ' = ' + c; steps = ['先把 ' + b + ' 移到等号右边：' + a + 'x = ' + c + ' - ' + b + ' = ' + (c - b), '两边同时除以 ' + a + '：x = ' + (c - b) + ' ÷ ' + a + ' = ' + x];
      } else {
        a = rnd(2, 6); x = rnd(2, 10); b = rnd(2, 10); c = a * (x + b);
        q = a + '(x + ' + b + ') = ' + c; steps = ['两边同时除以 ' + a + '：x + ' + b + ' = ' + c + ' ÷ ' + a + ' = ' + (x + b), '两边同时减去 ' + b + '：x = ' + (x + b) + ' - ' + b + ' = ' + x];
      }
      return { q: q + '，求 x。', ans: x, steps: steps, kn: '解方程（等式的性质）', err: '两边没有同时做相同的运算，或移项时忘记变号' };
    },
    'frac': function () {
      var dens = [2, 3, 4, 5, 6, 8, 10, 12];
      var d1, d2, n1, n2, op;
      if (Math.random() < 0.45) {
        // 同分母
        d1 = d2 = pick(dens);
        n1 = rnd(1, d1 - 1); n2 = rnd(1, d1 - 1);
        if (n1 === n2) n2 = n2 === d1 - 1 ? n2 - 1 : n2 + 1;
        op = Math.random() < 0.5 ? '+' : '-';
        if (op === '-' && n1 <= n2) { var t = n1; n1 = n2; n2 = t; }
        var num = op === '+' ? n1 + n2 : n1 - n2;
        var den = d1;
        var g = gcd(num, den);
        var rn = num / g, rd = den / g;
        var ansText = rd === 1 ? String(rn) : (rn + '/' + rd);
        return {
          q: n1 + '/' + d1 + ' ' + op + ' ' + n2 + '/' + d2 + ' = ?',
          ans: rn / rd,
          ansText: ansText,
          steps: ['同分母分数相' + (op === '+' ? '加' : '减') + '：分母不变，只把分子相' + (op === '+' ? '加' : '减'), n1 + '/' + d1 + ' ' + op + ' ' + n2 + '/' + d2 + ' = ' + num + '/' + den, rd === 1 ? ('结果是整数 ' + rn) : (g > 1 ? '约分（分子分母同时除以 ' + g + '）→ ' + ansText : '已经是最简分数：' + ansText)],
          kn: '同分母分数加减法', err: '把分母也相加减，或结果忘记约分'
        };
      }
      // 异分母
      var tries = 0;
      do {
        d1 = pick(dens); d2 = pick(dens);
        tries++;
      } while (d1 === d2 && tries < 20);
      if (d1 === d2) d2 = d1 === 2 ? 3 : 2;
      n1 = rnd(1, d1 - 1); n2 = rnd(1, d2 - 1);
      var L = lcm(d1, d2);
      var A = n1 * L / d1, B = n2 * L / d2;
      op = Math.random() < 0.6 ? '+' : '-';
      if (op === '-' && A <= B) { op = '+'; }
      var num2 = op === '+' ? A + B : A - B;
      var g2 = gcd(num2, L);
      var rn2 = num2 / g2, rd2 = L / g2;
      var ansText2 = rd2 === 1 ? String(rn2) : (rn2 + '/' + rd2);
      return {
        q: n1 + '/' + d1 + ' ' + op + ' ' + n2 + '/' + d2 + ' = ?',
        ans: rn2 / rd2,
        ansText: ansText2,
        steps: ['先通分：' + d1 + ' 和 ' + d2 + ' 的公分母是 ' + L, n1 + '/' + d1 + ' = ' + A + '/' + L + '，' + n2 + '/' + d2 + ' = ' + B + '/' + L, '同分母相' + (op === '+' ? '加' : '减') + '：' + A + '/' + L + ' ' + op + ' ' + B + '/' + L + ' = ' + num2 + '/' + L, g2 > 1 ? '约分（同时除以 ' + g2 + '）→ ' + ansText2 : '结果：' + ansText2],
        kn: '异分母分数加减法', err: '没有先通分就直接把分子分母相加减，或通分时分子忘记同倍扩大'
      };
    },
    'smart': function () {
      var mode = rnd(0, 2);
      if (mode === 0) {
        var a = rnd(12, 88) / 10;
        return {
          q: fmt(a) + ' × 99 + ' + fmt(a) + ' = ?',
          ans: Math.round(a * 100 * 10) / 10,
          steps: ['乘法分配律：' + fmt(a) + ' × 99 + ' + fmt(a) + ' × 1 = ' + fmt(a) + ' × (99 + 1)', '= ' + fmt(a) + ' × 100 = ' + fmt(a * 100)],
          kn: '乘法分配律（简便运算）', err: '没看出相同的因数 ' + fmt(a) + '，直接硬乘算出错'
        };
      }
      if (mode === 1) {
        var a2 = rnd(12, 88) / 10;
        return {
          q: fmt(a2) + ' × 101 - ' + fmt(a2) + ' = ?',
          ans: Math.round(a2 * 100 * 10) / 10,
          steps: ['乘法分配律：' + fmt(a2) + ' × 101 - ' + fmt(a2) + ' × 1 = ' + fmt(a2) + ' × (101 - 1)', '= ' + fmt(a2) + ' × 100 = ' + fmt(a2 * 100)],
          kn: '乘法分配律（简便运算）', err: '减号后面忘记把 ' + fmt(a2) + ' 看成 ' + fmt(a2) + ' × 1'
        };
      }
      var x = rnd(12, 88) / 10, y = 10 - x, b = rnd(12, 48) / 10;
      return {
        q: fmt(x) + ' × ' + fmt(b) + ' + ' + fmt(y) + ' × ' + fmt(b) + ' = ?',
        ans: Math.round(10 * b * 100) / 100,
        steps: ['两个乘法算式有相同因数 ' + fmt(b) + '，用乘法分配律逆用：', '(' + fmt(x) + ' + ' + fmt(y) + ') × ' + fmt(b) + ' = 10 × ' + fmt(b) + ' = ' + fmt(10 * b)],
        kn: '乘法分配律（简便运算）', err: '没有先凑整，或凑整时把 10 看错成 100'
      };
    }
  };
  var CALC_TYPES = [
    { id: 'all', name: '综合练习' }, { id: 'dec-add', name: '小数加减' }, { id: 'dec-mul', name: '小数乘法' },
    { id: 'dec-div', name: '小数除法' }, { id: 'eq', name: '解方程' }, { id: 'frac', name: '分数加减' }, { id: 'smart', name: '简便运算' }
  ];
  function genCalc(type) {
    var id = type === 'all' ? pick(['dec-add', 'dec-mul', 'dec-div', 'eq', 'frac', 'smart']) : type;
    var r = CALC_GENS[id]();
    r.type = id;
    return r;
  }

  // ================= 计算练习渲染 =================
  function renderCalc(box) {
    var type = 'all', round = null;

    function renderSetup() {
      var wrongs = getWrongs('math-calc');
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-h">🧮 计算练习（参数化生成）</div>'
        + '<div class="dr-sub" style="margin-top:4px">每次随机生成新题，做不完、背不熟。范围覆盖五年级上册：小数加减、小数乘除、解方程、分数加减、简便运算，每道题都带分步解析和典型错误提示。</div>'
        + '<div class="dr-top" style="margin-top:14px"><div class="dr-row">' + CALC_TYPES.map(function (t) {
            return '<button type="button" class="dr-chip' + (type === t.id ? ' on' : '') + '" data-t="' + t.id + '">' + t.name + '</button>';
          }).join('') + '</div></div>'
        + '<div class="dr-row"><button type="button" class="dr-btn" id="mcStart">开始练习（8 题）</button>'
        + '<button type="button" class="dr-btn ghost" id="mcStart4">来 4 题热热身</button></div>'
        + '<div class="dr-sub" style="margin-top:8px">提示：分数题用「分子/分母」格式作答（如 3/4）；得数写最简形式。</div>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:14px"><b>📕 计算错题本（' + wrongs.length + '）</b>'
            + '<div style="margin-top:4px">' + wrongs.slice(0, 3).map(function (w) { return esc(w.q); }).join('；') + (wrongs.length > 3 ? ' …' : '') + '</div>'
            + '<div class="dr-row"><button type="button" class="dr-btn ghost sm" id="mcReview">🔁 重练错题</button><button type="button" class="dr-btn ghost sm" id="mcClear">清空 </button></div></div>' : '')
        + '</div>';
      $$('[data-t]', box).forEach(function (b) { b.onclick = function () { type = b.dataset.t; renderSetup(); }; });
      $('#mcStart', box).onclick = function () { startRound(8); };
      $('#mcStart4', box).onclick = function () { startRound(4); };
      var rv = $('#mcReview', box);
      if (rv) rv.onclick = function () {
        var ws = getWrongs('math-calc').filter(function (w) { return w.q && w.ans != null; });
        if (!ws.length) return;
        round = { items: shuffle(ws).slice(0, 8), idx: 0, ok: 0, wrongs: [], answered: false, review: true };
        renderQ();
      };
      var cl = $('#mcClear', box); if (cl) cl.onclick = function () { clearWrong('math-calc'); renderSetup(); };
    }

    function startRound(n) {
      var items = [];
      for (var i = 0; i < n; i++) items.push(genCalc(type));
      round = { items: items, idx: 0, ok: 0, wrongs: [], answered: false };
      renderQ();
    }

    function renderQ() {
      var it = round.items[round.idx], total = round.items.length;
      round.answered = false;
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-top"><div class="dr-meta"><span>第 <b>' + (round.idx + 1) + '</b> / ' + total + ' 题</span><span>做对 <b style="color:var(--ok)">' + round.ok + '</b></span></div>'
        + '<button type="button" class="dr-btn ghost sm" id="mcQuit">退出本轮</button></div>'
        + '<div class="dr-bar"><i style="width:' + Math.round(round.idx / total * 100) + '%"></i></div>'
        + '<div class="dr-sub"><span class="dr-tag">' + esc(it.kn || '计算') + '</span></div>'
        + '<div class="dr-q">' + esc(it.q) + '<small>只填得数，不带单位；分数写成 3/4 这种形式</small></div>'
        + '<input class="dr-input" id="mcInput" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="输入答案..." maxlength="16">'
        + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="mcSubmit">提交</button>'
        + '<button type="button" class="dr-btn ghost" id="mcSkip">不会，看解析</button></div>'
        + '<div id="mcFb"></div></div>';
      var inp = $('#mcInput', box);
      inp.focus();
      $('#mcQuit', box).onclick = function () { round = null; renderSetup(); };
      $('#mcSubmit', box).onclick = function () { submit(inp.value, false); };
      $('#mcSkip', box).onclick = function () { submit(inp.value, true); };
      inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(inp.value, false); } };
    }

    function stepsHtml(steps) {
      return '<ol>' + (steps || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    }

    function submit(val, skipped) {
      if (!round || round.answered) return;
      var it = round.items[round.idx];
      var v = parseNum(val);
      var right = !skipped && !isNaN(v) && closeNum(v, it.ans, 1e-4);
      round.answered = true;
      var inp = $('#mcInput', box);
      if (inp) { inp.classList.add(right ? 'ok' : 'no'); inp.disabled = true; }
      var fb = $('#mcFb', box);
      if (right) {
        round.ok++;
        bumpStat('math-calc', true);
        removeWrong('math-calc', it.q, 'k');
        fb.innerHTML = '<div class="dr-feedback ok"><b class="big">✅ 算对了！</b>' + stepsHtml(it.steps) + '</div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="mcNext">下一题 →</button></div>';
      } else {
        bumpStat('math-calc', false);
        round.wrongs.push(it);
        addWrong('math-calc', { k: it.q, q: it.q, ans: it.ans, ansText: it.ansText || fmt(it.ans), steps: it.steps, kn: it.kn, err: it.err }, 'k');
        fb.innerHTML = '<div class="dr-feedback no"><b class="big">' + (skipped ? '📖 解析：' : '❌ 正确答案：') + esc(it.ansText || fmt(it.ans)) + '</b>'
          + (skipped ? '' : '<div style="margin-top:4px;font-size:13px">你填的是：' + (String(val || '').trim() ? esc(val) : '（空）') + '</div>')
          + stepsHtml(it.steps)
          + (it.err ? '<div class="dr-expl">⚠️ 常见错误：' + esc(it.err) + '</div>' : '')
          + '<div class="dr-row" style="margin-top:10px"><button type="button" class="dr-btn ghost sm" id="mcAi">✨ 讲讲为什么错</button></div></div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="mcNext">下一题 →</button></div>';
        var ai = $('#mcAi', fb);
        if (ai) ai.onclick = function () {
          askAI('math', it.kn || '计算', it.q, '常见错误：' + (it.err || '计算过程出错'));
        };
      }
      $('#mcNext', fb).onclick = function () { round.idx++; if (round.idx >= round.items.length) renderDone(); else renderQ(); };
      if (right) setTimeout(function () { var n = $('#mcNext', box); if (n && round && round.answered) n.click(); }, 1000);
    }

    function renderDone() {
      var total = round.items.length, rate = Math.round(round.ok / total * 100), wrongs = round.wrongs;
      box.innerHTML = '<div class="dr-card" style="text-align:center">'
        + '<div style="font-size:46px">' + (rate >= 90 ? '🎉' : rate >= 70 ? '👍' : '💪') + '</div>'
        + '<h3 style="margin:6px 0">本轮计算完成</h3>'
        + '<p style="color:var(--sub);font-size:14px">做对 <b style="color:var(--ok);font-size:20px">' + round.ok + '</b> / ' + total + ' 题　正确率 <b>' + rate + '%</b></p>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:12px;text-align:left"><b>📕 本轮错题（' + wrongs.length + '）</b><div style="margin-top:4px">' + wrongs.map(function (w) { return esc(w.q) + '（答案：' + esc(w.ansText || fmt(w.ans)) + '）'; }).join('<br>') + '</div></div>' : '<p style="color:var(--ok);font-size:13px;margin-top:8px">全对！可以挑战更难的题量。</p>')
        + '<div class="dr-row" style="justify-content:center;margin-top:14px">'
        + (wrongs.length ? '<button type="button" class="dr-btn" id="mcAgainWrong">🔁 重练本轮错题</button>' : '')
        + '<button type="button" class="dr-btn ghost" id="mcAgain">再来一轮</button>'
        + '<button type="button" class="dr-btn ghost" id="mcBack">返回设置</button></div></div>';
      var aw = $('#mcAgainWrong', box); if (aw) aw.onclick = function () { round = { items: shuffle(wrongs), idx: 0, ok: 0, wrongs: [], answered: false }; renderQ(); };
      $('#mcAgain', box).onclick = function () { startRound(8); };
      $('#mcBack', box).onclick = function () { renderSetup(); };
    }

    renderSetup();
  }

  // ================= 应用题生成器（10+ 方法，参数化不重样） =================
  var WORD_GENS = {
    guiyi: {
      name: '归一问题',
      gen: function () {
        var p = rnd(3, 9), n1 = rnd(2, 6), n2 = rnd(3, 9);
        var c1 = p * n1, ans = p * n2;
        return {
          method: '归一问题', kn: '归一问题（先求一份）',
          q: '买 ' + n1 + ' 支同样的钢笔一共 ' + c1 + ' 元。照这样计算，买 ' + n2 + ' 支这样的钢笔要多少元？',
          ans: ans,
          steps: ['先求 1 支钢笔的价钱（一份）：' + c1 + ' ÷ ' + n1 + ' = ' + p + '（元）', '再求 ' + n2 + ' 支的价钱：' + p + ' × ' + n2 + ' = ' + ans + '（元）'],
          err: '直接用总价乘支数；归一问题必须先求“一份”是多少'
        };
      }
    },
    guizong: {
      name: '归总问题',
      gen: function () {
        var p1, g1, total, p2;
        for (var t = 0; t < 30; t++) {
          p1 = rnd(2, 6); g1 = rnd(3, 8); total = p1 * g1;
          var ds = [];
          for (var d = 2; d <= 9; d++) if (total % d === 0 && d !== p1) ds.push(d);
          if (ds.length) { p2 = pick(ds); break; }
        }
        var ans = total / p2;
        return {
          method: '归总问题', kn: '归总问题（先求总数）',
          q: '同学们排队做操，每行站 ' + p1 + ' 人，正好站了 ' + g1 + ' 行。如果改成每行站 ' + p2 + ' 人，可以站多少行？',
          ans: ans,
          steps: ['先求总人数（总数）：' + p1 + ' × ' + g1 + ' = ' + total + '（人）', '再求行数：' + total + ' ÷ ' + p2 + ' = ' + ans + '（行）'],
          err: '拿行数直接相除；归总问题要先求总数，再重新分配'
        };
      }
    },
    hecha: {
      name: '和差问题',
      gen: function () {
        var b = rnd(8, 30), d = rnd(2, 20), a = b + d, S = a + b;
        return {
          method: '和差问题', kn: '和差问题（和+差）÷2=大数',
          q: '小明和小红一共有 ' + S + ' 张邮票，小明比小红多 ' + d + ' 张。小明有多少张邮票？',
          ans: a,
          steps: ['和差公式：大数 =（和 + 差）÷ 2', '(' + S + ' + ' + d + ') ÷ 2 = ' + a + '（张）——小明', '检验：小数 =（' + S + ' - ' + d + '）÷ 2 = ' + b + '（张），' + a + ' + ' + b + ' = ' + S],
          err: '用（和 - 差）÷2 算出的是小数（小红），别搞反'
        };
      }
    },
    hebei: {
      name: '和倍问题',
      gen: function () {
        var b = rnd(4, 20), k = rnd(2, 5), a = b * k, S = a + b;
        return {
          method: '和倍问题', kn: '和倍问题（和÷(倍数+1)=1份）',
          q: '果园里苹果树和梨树一共 ' + S + ' 棵，苹果树的棵数是梨树的 ' + k + ' 倍。梨树有多少棵？',
          ans: b,
          steps: ['把梨树看作 1 份，苹果树是 ' + k + ' 份，一共 ' + (k + 1) + ' 份', '梨树：' + S + ' ÷ (' + k + ' + 1) = ' + b + '（棵）', '苹果树：' + b + ' × ' + k + ' = ' + a + '（棵）'],
          err: '直接用和除以倍数（忘了倍数是“几份 + 1 份”）'
        };
      }
    },
    chabei: {
      name: '差倍问题',
      gen: function () {
        var b = rnd(4, 18), k = rnd(2, 4), a = b * k, D = a - b;
        return {
          method: '差倍问题', kn: '差倍问题（差÷(倍数-1)=1份）',
          q: '图书角的故事书比科技书多 ' + D + ' 本，故事书的本数是科技书的 ' + k + ' 倍。科技书有多少本？',
          ans: b,
          steps: ['把科技书看作 1 份，故事书是 ' + k + ' 份，多出来的 ' + (k - 1) + ' 份就是 ' + D + ' 本', '科技书：' + D + ' ÷ (' + k + ' - 1) = ' + b + '（本）', '故事书：' + b + ' × ' + k + ' = ' + a + '（本）'],
          err: '用差除以倍数；差倍问题要用差除以（倍数 - 1）'
        };
      }
    },
    jitu: {
      name: '鸡兔同笼',
      gen: function () {
        var r = rnd(2, 8), c = rnd(4, 12), H = r + c, L = 2 * c + 4 * r;
        return {
          method: '鸡兔同笼', kn: '鸡兔同笼（假设法）',
          q: '笼子里有鸡和兔共 ' + H + ' 只，一共有 ' + L + ' 只脚。兔有多少只？',
          ans: r,
          steps: ['假设全是鸡：一共 2 × ' + H + ' = ' + (2 * H) + ' 只脚', '比实际少了：' + L + ' - ' + (2 * H) + ' = ' + (L - 2 * H) + ' 只脚', '每只兔比鸡多 2 只脚 → 兔：' + (L - 2 * H) + ' ÷ 2 = ' + r + '（只）', '鸡：' + H + ' - ' + r + ' = ' + c + '（只）'],
          err: '忘记每换一只兔只多 2 只脚，或最后答成鸡的只数'
        };
      }
    },
    xiangyu: {
      name: '相遇问题',
      gen: function () {
        var v1 = rnd(40, 70), v2 = rnd(45, 80), t = rnd(3, 8);
        var dist = (v1 + v2) * t;
        if (Math.random() < 0.5) {
          return {
            method: '相遇问题', kn: '相遇问题（路程÷速度和=时间）',
            q: '甲、乙两车同时从相距 ' + dist + ' 千米的两地相向而行，甲车每小时行 ' + v1 + ' 千米，乙车每小时行 ' + v2 + ' 千米。几小时后两车相遇？',
            ans: t,
            steps: ['速度和：' + v1 + ' + ' + v2 + ' = ' + (v1 + v2) + '（千米/时）', '相遇时间 = 路程 ÷ 速度和：' + dist + ' ÷ ' + (v1 + v2) + ' = ' + t + '（小时）'],
            err: '直接用路程除以一个速度；相遇问题要除以“速度和”'
          };
        }
        return {
          method: '相遇问题', kn: '相遇问题（速度和×时间=路程）',
          q: '甲、乙两车同时从两地相向而行，甲车每小时行 ' + v1 + ' 千米，乙车每小时行 ' + v2 + ' 千米，' + t + ' 小时后两车相遇。两地相距多少千米？',
          ans: dist,
          steps: ['速度和：' + v1 + ' + ' + v2 + ' = ' + (v1 + v2) + '（千米/时）', '总路程 = 速度和 × 相遇时间：' + (v1 + v2) + ' × ' + t + ' = ' + dist + '（千米）'],
          err: '只算了一辆车的路程，忘了两车同时走，要用速度和'
        };
      }
    },
    zhuiji: {
      name: '追及问题',
      gen: function () {
        var v1 = rnd(45, 65), d = rnd(5, 20), v2 = v1 + d, t = rnd(3, 8), s = d * t;
        return {
          method: '追及问题', kn: '追及问题（追及路程÷速度差=时间）',
          q: '小华每分钟走 ' + v1 + ' 米，小强每分钟走 ' + v2 + ' 米。小强在小华后面 ' + s + ' 米处，两人同时同向出发，几分钟后小强追上小华？',
          ans: t,
          steps: ['速度差：' + v2 + ' - ' + v1 + ' = ' + d + '（米/分）', '追及时间 = 追及路程 ÷ 速度差：' + s + ' ÷ ' + d + ' = ' + t + '（分）'],
          err: '用两人的速度之和去除；同向追及要用速度差'
        };
      }
    },
    zhishu: {
      name: '植树问题',
      gen: function () {
        var d = rnd(4, 10), n = rnd(4, 15), L = d * n;
        if (Math.random() < 0.6) {
          return {
            method: '植树问题', kn: '植树问题（两端都栽：棵数=间隔数+1）',
            q: '一条 ' + L + ' 米长的小路，每隔 ' + d + ' 米栽一棵树（两端都栽）。一共要栽多少棵树？',
            ans: n + 1,
            steps: ['先求间隔数：' + L + ' ÷ ' + d + ' = ' + n + '（个）', '两端都栽：棵数 = 间隔数 + 1 = ' + n + ' + 1 = ' + (n + 1) + '（棵）'],
            err: '算完间隔数就写答案，忘了两端都栽要 “+1”'
          };
        }
        return {
          method: '植树问题', kn: '植树问题（封闭图形：棵数=间隔数）',
          q: '一个圆形花坛的周长是 ' + L + ' 米，每隔 ' + d + ' 米摆一盆花。一共要摆多少盆花？',
          ans: n,
          steps: ['圆形是封闭图形，首尾重合，棵数 = 间隔数', '间隔数：' + L + ' ÷ ' + d + ' = ' + n + '（盆）'],
          err: '圆形花坛错加 1；封闭图形中棵数和间隔数相等'
        };
      }
    },
    yingkui: {
      name: '盈亏问题',
      gen: function () {
        var n, a, r, b, m, tries = 0;
        do {
          n = rnd(5, 15); a = rnd(3, 6); r = rnd(1, a - 1);
          b = a + rnd(1, 2);
          m = (b - a) * n - r;
          tries++;
        } while (m <= 0 && tries < 60);
        if (m <= 0) { n = 10; a = 4; r = 3; b = 5; m = (b - a) * n - r; } // 兜底：m = 7
        return {
          method: '盈亏问题', kn: '盈亏问题（(盈+亏)÷两次分配差=份数）',
          q: '老师给小朋友分糖果，如果每人分 ' + a + ' 个，还剩 ' + r + ' 个；如果每人分 ' + b + ' 个，还缺 ' + m + ' 个。一共有多少个小朋友？',
          ans: n,
          steps: ['每人多分 ' + (b - a) + ' 个，结果从“多 ' + r + ' 个”变成“缺 ' + m + ' 个”，一共相差 ' + (r + m) + ' 个', '小朋友人数 =（余 + 缺）÷ 两次分配差 =（' + r + ' + ' + m + '）÷（' + b + ' - ' + a + '）= ' + n + '（人）', '糖果数：' + a + ' × ' + n + ' + ' + r + ' = ' + (a * n + r) + '（个）'],
          err: '把“余”和“缺”相减；盈亏问题要把余和缺相加'
        };
      }
    },
    nianling: {
      name: '年龄问题',
      gen: function () {
        var k = 2, x = rnd(2, 10), b = rnd(6, 12), a = k * b + (k - 1) * x;
        return {
          method: '年龄问题', kn: '年龄问题（年龄差不变）',
          q: '今年爸爸 ' + a + ' 岁，小明 ' + b + ' 岁。几年后爸爸的年龄正好是小明的 ' + k + ' 倍？',
          ans: x,
          steps: ['两人的年龄差永远不变：' + a + ' - ' + b + ' = ' + (a - b) + '（岁）', '几年后小明年龄 = 年龄差 ÷（倍数 - 1）= ' + (a - b) + ' ÷ ' + (k - 1) + ' = ' + (b + x) + '（岁）', '再减去小明今年的年龄：' + (b + x) + ' - ' + b + ' = ' + x + '（年）'],
          err: '把两人的年龄差也当成会变；年龄问题抓住“差不变”'
        };
      }
    },
    huanyuan: {
      name: '还原问题',
      gen: function () {
        var x = rnd(5, 30), a = rnd(3, 15), b = rnd(2, 5), c = rnd(5, 25);
        var d = (x + a) * b - c;
        return {
          method: '还原问题', kn: '还原问题（倒推法）',
          q: '一个数加上 ' + a + '，再乘 ' + b + '，最后减去 ' + c + '，结果是 ' + d + '。这个数是多少？',
          ans: x,
          steps: ['从结果倒着推：减变加、乘变除、加变减', '先加回减去的：' + d + ' + ' + c + ' = ' + (d + c), '再除以 ' + b + '：' + (d + c) + ' ÷ ' + b + ' = ' + (x + a), '最后减去 ' + a + '：' + (x + a) + ' - ' + a + ' = ' + x],
          err: '顺推或者顺序搞反；逆推时每一步都要用相反的运算'
        };
      }
    },
    pingjun: {
      name: '平均数问题',
      gen: function () {
        var a = rnd(80, 94);
        var m = rnd(85, 95), total = m * 4, b = total - 3 * a;
        var fix = 0;
        while (b < 60 || b > 100) {
          m = rnd(84, 94); total = 4 * m; b = total - 3 * a; fix++;
          if (fix > 50) { a = 85; b = 4 * 88 - 3 * 85; break; }
        }
        return {
          method: '平均数问题', kn: '平均数（总数÷份数）',
          q: '小明前三次数学测验的平均分是 ' + a + ' 分，第四次得了 ' + b + ' 分。他四次测验的平均分是多少分？',
          ans: (3 * a + b) / 4,
          steps: ['前三次总分：' + a + ' × 3 = ' + (3 * a) + '（分）', '四次总分：' + (3 * a) + ' + ' + b + ' = ' + (3 * a + b) + '（分）', '四次平均分：' + (3 * a + b) + ' ÷ 4 = ' + ((3 * a + b) / 4) + '（分）'],
          err: '直接把两个平均分再平均；先求总分再除以份数'
        };
      }
    }
  };
  var WORD_METHODS = [{ id: 'all', name: '综合随机' }];
  Object.keys(WORD_GENS).forEach(function (k) { WORD_METHODS.push({ id: k, name: WORD_GENS[k].name }); });

  function genWord(methodId) {
    var id = methodId === 'all' ? pick(Object.keys(WORD_GENS)) : methodId;
    return WORD_GENS[id].gen();
  }

  // ================= 应用题渲染 =================
  function renderWord(box) {
    var method = 'all', round = null;

    function renderSetup() {
      var wrongs = getWrongs('math-word');
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-h">🧠 应用题（按方法生成）</div>'
        + '<div class="dr-sub" style="margin-top:4px">按小学常用 10 多种解题模型随机生成新题（归一、归总、和差、和倍、差倍、鸡兔同笼、相遇、追及、植树、盈亏、年龄、还原、平均数）。每题给出分步解析和“典型错误”提示，做完就知道错在哪一步。</div>'
        + '<div class="dr-top" style="margin-top:14px"><div class="dr-row">' + WORD_METHODS.map(function (m) {
            return '<button type="button" class="dr-chip' + (method === m.id ? ' on' : '') + '" data-m="' + m.id + '">' + m.name + '</button>';
          }).join('') + '</div></div>'
        + '<div class="dr-row"><button type="button" class="dr-btn" id="mwStart">开始练习（5 题）</button>'
        + '<button type="button" class="dr-btn ghost" id="mwStart3">来 3 题</button></div>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:14px"><b>📕 应用题错题本（' + wrongs.length + '）</b>'
            + '<div style="margin-top:4px">' + wrongs.slice(0, 3).map(function (w) { return esc(w.q); }).join('；') + (wrongs.length > 3 ? ' …' : '') + '</div>'
            + '<div class="dr-row"><button type="button" class="dr-btn ghost sm" id="mwReview">🔁 重练错题</button><button type="button" class="dr-btn ghost sm" id="mwClear">清空</button></div></div>' : '')
        + '</div>';
      $$('[data-m]', box).forEach(function (b) { b.onclick = function () { method = b.dataset.m; renderSetup(); }; });
      $('#mwStart', box).onclick = function () { startRound(5); };
      $('#mwStart3', box).onclick = function () { startRound(3); };
      var rv = $('#mwReview', box);
      if (rv) rv.onclick = function () {
        var ws = getWrongs('math-word').filter(function (w) { return w.q && w.ans != null; });
        if (!ws.length) return;
        round = { items: shuffle(ws).slice(0, 5), idx: 0, ok: 0, wrongs: [], answered: false };
        renderQ();
      };
      var cl = $('#mwClear', box); if (cl) cl.onclick = function () { clearWrong('math-word'); renderSetup(); };
    }

    function startRound(n) {
      var items = [];
      for (var i = 0; i < n; i++) items.push(genWord(method));
      round = { items: items, idx: 0, ok: 0, wrongs: [], answered: false };
      renderQ();
    }

    function renderQ() {
      var it = round.items[round.idx], total = round.items.length;
      round.answered = false;
      box.innerHTML = '<div class="dr-card">'
        + '<div class="dr-top"><div class="dr-meta"><span>第 <b>' + (round.idx + 1) + '</b> / ' + total + ' 题</span><span>做对 <b style="color:var(--ok)">' + round.ok + '</b></span></div>'
        + '<button type="button" class="dr-btn ghost sm" id="mwQuit">退出本轮</button></div>'
        + '<div class="dr-bar"><i style="width:' + Math.round(round.idx / total * 100) + '%"></i></div>'
        + '<div class="dr-sub"><span class="dr-tag">' + esc(it.method) + '</span></div>'
        + '<div class="dr-q" style="font-size:18px;font-weight:700;line-height:1.9">' + esc(it.q) + '<small>只填最终结果的数字，不带单位</small></div>'
        + '<input class="dr-input" id="mwInput" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="输入答案数字..." maxlength="16">'
        + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="mwSubmit">提交</button>'
        + '<button type="button" class="dr-btn ghost" id="mwSkip">不会，看怎么解</button></div>'
        + '<div id="mwFb"></div></div>';
      var inp = $('#mwInput', box);
      inp.focus();
      $('#mwQuit', box).onclick = function () { round = null; renderSetup(); };
      $('#mwSubmit', box).onclick = function () { submit(inp.value, false); };
      $('#mwSkip', box).onclick = function () { submit(inp.value, true); };
      inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(inp.value, false); } };
    }

    function stepsHtml(steps) {
      return '<ol>' + (steps || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    }

    function submit(val, skipped) {
      if (!round || round.answered) return;
      var it = round.items[round.idx];
      var v = parseNum(val);
      var right = !skipped && !isNaN(v) && closeNum(v, it.ans, 1e-4);
      round.answered = true;
      var inp = $('#mwInput', box);
      if (inp) { inp.classList.add(right ? 'ok' : 'no'); inp.disabled = true; }
      var fb = $('#mwFb', box);
      if (right) {
        round.ok++;
        bumpStat('math-word', true);
        removeWrong('math-word', it.q, 'k');
        fb.innerHTML = '<div class="dr-feedback ok"><b class="big">✅ 解对了！</b>' + stepsHtml(it.steps) + '</div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="mwNext">下一题 →</button></div>';
      } else {
        bumpStat('math-word', false);
        round.wrongs.push(it);
        addWrong('math-word', { k: it.q, q: it.q, ans: it.ans, method: it.method, kn: it.kn, steps: it.steps, err: it.err }, 'k');
        fb.innerHTML = '<div class="dr-feedback no"><b class="big">' + (skipped ? '📖 正确解法：' : '❌ 正确答案：') + it.ans + '</b>'
          + (skipped ? '' : '<div style="margin-top:4px;font-size:13px">你填的是：' + (String(val || '').trim() ? esc(val) : '（空）') + '</div>')
          + stepsHtml(it.steps)
          + (it.err ? '<div class="dr-expl">⚠️ 典型错误：' + esc(it.err) + '</div>' : '')
          + '<div class="dr-row" style="margin-top:10px"><button type="button" class="dr-btn ghost sm" id="mwAi">✨ 讲讲这道题</button></div></div>'
          + '<div class="dr-row" style="margin-top:12px"><button type="button" class="dr-btn" id="mwNext">下一题 →</button></div>';
        var ai = $('#mwAi', fb);
        if (ai) ai.onclick = function () { askAI('math', it.kn || it.method, it.q, '典型错误：' + (it.err || '')); };
      }
      $('#mwNext', fb).onclick = function () { round.idx++; if (round.idx >= round.items.length) renderDone(); else renderQ(); };
      if (right) setTimeout(function () { var n = $('#mwNext', box); if (n && round && round.answered) n.click(); }, 1000);
    }

    function renderDone() {
      var total = round.items.length, rate = Math.round(round.ok / total * 100), wrongs = round.wrongs;
      box.innerHTML = '<div class="dr-card" style="text-align:center">'
        + '<div style="font-size:46px">' + (rate >= 90 ? '🎉' : rate >= 70 ? '👍' : '💪') + '</div>'
        + '<h3 style="margin:6px 0">本轮应用题完成</h3>'
        + '<p style="color:var(--sub);font-size:14px">做对 <b style="color:var(--ok);font-size:20px">' + round.ok + '</b> / ' + total + ' 题　正确率 <b>' + rate + '%</b></p>'
        + (wrongs.length ? '<div class="dr-wrong-item" style="margin-top:12px;text-align:left"><b>📕 本轮错题（' + wrongs.length + '）</b><div style="margin-top:4px">' + wrongs.map(function (w) { return '【' + esc(w.method) + '】' + esc(w.q) + ' → ' + w.ans; }).join('<br>') + '</div></div>' : '<p style="color:var(--ok);font-size:13px;margin-top:8px">全对！换个方法再练。</p>')
        + '<div class="dr-row" style="justify-content:center;margin-top:14px">'
        + (wrongs.length ? '<button type="button" class="dr-btn" id="mwAgainWrong">🔁 重练本轮错题</button>' : '')
        + '<button type="button" class="dr-btn ghost" id="mwAgain">再来一轮</button>'
        + '<button type="button" class="dr-btn ghost" id="mwBack">返回设置</button></div></div>';
      var aw = $('#mwAgainWrong', box); if (aw) aw.onclick = function () { round = { items: shuffle(wrongs), idx: 0, ok: 0, wrongs: [], answered: false }; renderQ(); };
      $('#mwAgain', box).onclick = function () { startRound(5); };
      $('#mwBack', box).onclick = function () { renderSetup(); };
    }

    renderSetup();
  }

  register('math', [
    { id: 'math-calc', label: '🧮 计算练习', render: renderCalc },
    { id: 'math-word', label: '🧠 应用题', render: renderWord }
  ]);
})();
/* ---------- 科学：图形讲解（5 个可交互概念动画） ---------- */
(function () {
  'use strict';

  var FONT = "-apple-system,'PingFang SC','Microsoft YaHei',sans-serif";

  // ================= 1. 月相变化 =================
  function vizMoon(card) {
    card.innerHTML = '<div class="dr-top"><div><div class="dr-h">🌙 月相变化</div><div class="dr-sub">拖动下面的滑块，看一个月里月亮被照亮的部分怎样变化。</div></div><span class="dr-tag">地球与宇宙</span></div>'
      + '<div class="dr-viz-wrap"><div class="dr-viz-stage"><canvas id="svMoon" width="260" height="240" style="max-width:100%"></canvas></div>'
      + '<div class="dr-viz-side">'
      + '<label class="dr-sub" style="font-weight:700;color:var(--ink)">农历第 <b id="svMoonDay" style="color:var(--p1)">7.5</b> 天</label>'
      + '<input type="range" id="svMoonRange" class="dr-slider" min="0" max="29.5" step="0.5" value="7.5">'
      + '<div id="svMoonInfo" class="dr-feedback ok" style="margin-top:10px;font-size:13.5px"></div>'
      + '<div class="dr-legend"><span>🟡 亮面 = 太阳照到、我们又能看到的部分</span><span>🔵 暗面 = 背对我们的一面</span></div>'
      + '<div class="dr-sub" style="margin-top:8px">规律：新月（初一）→ 上弦月（初七、初八）→ 满月（十五、十六）→ 下弦月（廿二、廿三），周期约 <b>29.5 天</b>。上弦月亮面在右边，下弦月亮面在左边。</div>'
      + '</div></div>';

    var cv = document.getElementById('svMoon');
    var ctx = cv.getContext('2d');
    var range = document.getElementById('svMoonRange');
    var info = document.getElementById('svMoonInfo');
    var lab = document.getElementById('svMoonDay');
    var cx = 130, cy = 118, r = 74;

    function phaseName(f) {
      if (f < 0.03 || f > 0.97) return '新月（朔）';
      if (f < 0.22) return '娥眉月（渐盈）';
      if (f < 0.28) return '上弦月';
      if (f < 0.47) return '盈凸月';
      if (f < 0.53) return '满月（望）';
      if (f < 0.72) return '亏凸月';
      if (f < 0.78) return '下弦月';
      return '残月（渐亏）';
    }

    function draw(day) {
      var f = (day / 29.53) % 1;
      var th = f * Math.PI * 2;
      var sx = Math.sin(th), sz = -Math.cos(th);
      // 背景夜空
      ctx.fillStyle = '#0b1b3a';
      ctx.fillRect(0, 0, cv.width, cv.height);
      // 星星
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      [[22, 26], [232, 40], [44, 210], [212, 206], [18, 120], [246, 140], [118, 18], [180, 226]].forEach(function (p) {
        ctx.beginPath(); ctx.arc(p[0], p[1], 1.4, 0, 7); ctx.fill();
      });
      // 月面逐像素计算明暗（法线 · 太阳方向）
      var size = 2 * r + 2;
      var img = ctx.createImageData(size, size);
      var data = img.data;
      for (var y = 0; y < size; y++) {
        for (var x = 0; x < size; x++) {
          var i = (y * size + x) * 4;
          data[i] = 11; data[i + 1] = 27; data[i + 2] = 58; data[i + 3] = 255;
          var dx = x - r - 0.5, dy = y - r - 0.5;
          var d2 = dx * dx + dy * dy;
          if (d2 > r * r) continue;
          var nx = dx / r, ny = dy / r;
          var nz = Math.sqrt(r * r - d2) / r;
          var dot = nx * sx + nz * sz;
          var lit = dot > 0.02;
          if (lit) { data[i] = 255; data[i + 1] = 246; data[i + 2] = 214; data[i + 3] = 255; }
          else { data[i] = 34; data[i + 1] = 46; data[i + 2] = 74; data[i + 3] = 255; }
        }
      }
      ctx.putImageData(img, cx - r - 1, cy - r - 1);
      // 暗面轮廓
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 1.5; ctx.stroke();

      var illum = Math.round((1 - Math.cos(th)) / 2 * 100);
      lab.textContent = day.toFixed(1);
      info.innerHTML = '<b>月相：' + phaseName(f) + '</b><br>亮面约占 <b>' + illum + '%</b>' + (day < 14.8 ? '（正在变圆）' : '（正在变缺）');
    }

    range.oninput = function () { draw(parseFloat(range.value)); };
    draw(parseFloat(range.value));
  }

  // ================= 2. 太阳系 =================
  function vizSolar(card) {
    card.innerHTML = '<div class="dr-top"><div><div class="dr-h">🪐 太阳系八大行星</div><div class="dr-sub">点一颗行星看它的资料；轨道是示意比例，不是真实距离比例。</div></div><span class="dr-tag">地球与宇宙</span></div>'
      + '<div class="dr-viz-wrap"><div class="dr-viz-stage"><canvas id="svSolar" width="300" height="300" style="max-width:100%;cursor:pointer"></canvas>'
      + '<div class="dr-row" style="justify-content:center;margin-top:8px"><button type="button" class="dr-btn ghost sm" id="svSolarPause">⏸ 暂停</button><button type="button" class="dr-btn ghost sm" id="svSolarSpeed">⏩ 加速</button></div></div>'
      + '<div class="dr-viz-side"><div id="svSolarInfo" class="dr-feedback ok" style="font-size:13.5px"></div>'
      + '<div class="dr-sub" style="margin-top:8px">离太阳由近到远：水星 → 金星 → 地球 → 火星 → 木星 → 土星 → 天王星 → 海王星。<br>越靠外的行星，公转一圈用的时间越长。</div></div></div>';

    var cv = document.getElementById('svSolar');
    var ctx = cv.getContext('2d');
    var info = document.getElementById('svSolarInfo');
    var planets = [
      { name: '水星', r: 28, size: 3.2, color: '#b9ada1', period: 0.24, fact: '离太阳最近、体积最小的行星，没有大气层，白天和黑夜温差极大。' },
      { name: '金星', r: 38, size: 4.2, color: '#e6c07b', period: 0.62, fact: '夜空中最亮的行星之一，表面温度很高，清晨或黄昏常能看到。' },
      { name: '地球', r: 49, size: 4.6, color: '#4d8ef7', period: 1, fact: '我们的家园，公转一圈约 365 天，是目前已知唯一有生命的行星。' },
      { name: '火星', r: 61, size: 4.0, color: '#d9603b', period: 1.88, fact: '红色的星球，表面有高大的火山和峡谷，是人类探测最多的行星之一。' },
      { name: '木星', r: 78, size: 8.5, color: '#d8a878', period: 11.9, fact: '太阳系最大的行星，表面有一个著名的“大红斑”风暴。' },
      { name: '土星', r: 95, size: 7.5, color: '#e3c07a', period: 29.5, fact: '有壮观的行星环，环由许多冰块和岩石碎片组成。' },
      { name: '天王星', r: 110, size: 6.0, color: '#7fd3d7', period: 84, fact: '几乎“躺着”自转，公转一圈要 84 年左右。' },
      { name: '海王星', r: 123, size: 5.6, color: '#4f78e0', period: 165, fact: '离太阳最远的行星，大气运动剧烈，风速极快。' }
    ];
    var cx = 150, cy = 146;
    var t = 0, running = true, speed = 1, raf = 0, selected = 2;
    var angles = planets.map(function (p, i) { return i * 0.9; });

    function pickPlanet(mx, my) {
      var best = -1, bd = 16;
      planets.forEach(function (p, i) {
        var x = cx + Math.cos(angles[i]) * p.r, y = cy + Math.sin(angles[i]) * p.r;
        var d = Math.sqrt((x - mx) * (x - mx) + (y - my) * (y - my));
        if (d < p.size + 9 && d < bd) { bd = d; best = i; }
      });
      return best;
    }
    function showInfo(i) {
      var p = planets[i];
      var periodText = p.period < 1 ? (p.period * 12).toFixed(1) + ' 个月' : (p.period === 1 ? '1 年（约 365 天）' : p.period + ' 年');
      info.innerHTML = '<b style="font-size:15px">' + p.name + '</b><br>公转周期：<b>' + periodText + '</b><br>' + p.fact;
    }
    function draw() {
      ctx.fillStyle = '#0b1633';
      ctx.fillRect(0, 0, 300, 300);
      // 轨道
      ctx.strokeStyle = 'rgba(255,255,255,.12)';
      ctx.lineWidth = 1;
      planets.forEach(function (p) { ctx.beginPath(); ctx.arc(cx, cy, p.r, 0, Math.PI * 2); ctx.stroke(); });
      // 太阳
      var g = ctx.createRadialGradient(cx, cy, 2, cx, cy, 22);
      g.addColorStop(0, '#fff3b0'); g.addColorStop(0.55, '#ffcc33'); g.addColorStop(1, 'rgba(255,180,30,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, 22, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.arc(cx, cy, 10, 0, Math.PI * 2); ctx.fill();
      // 行星
      planets.forEach(function (p, i) {
        var x = cx + Math.cos(angles[i]) * p.r, y = cy + Math.sin(angles[i]) * p.r;
        if (p.name === '土星') {
          ctx.strokeStyle = 'rgba(227,192,122,.75)'; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.ellipse(x, y, p.size + 6, 2.4, 0.4, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(x, y, p.size, 0, Math.PI * 2); ctx.fill();
        if (i === selected) {
          ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(x, y, p.size + 4, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.fillStyle = 'rgba(255,255,255,.68)';
        ctx.font = '10px ' + FONT;
        ctx.fillText(p.name, x - p.size, y - p.size - 4);
      });
    }
    function loop() {
      if (!running) return;
      t += 0.016 * speed;
      for (var i = 0; i < planets.length; i++) {
        angles[i] += 0.016 * speed * 0.55 / Math.sqrt(planets[i].period);
      }
      draw();
      raf = requestAnimationFrame(loop);
    }
    cv.addEventListener('click', function (e) {
      var rect = cv.getBoundingClientRect();
      var mx = (e.clientX - rect.left) * (cv.width / rect.width);
      var my = (e.clientY - rect.top) * (cv.height / rect.height);
      var i = pickPlanet(mx, my);
      if (i >= 0) { selected = i; showInfo(i); draw(); }
    });
    var pauseBtn = document.getElementById('svSolarPause');
    pauseBtn.onclick = function () {
      running = !running;
      pauseBtn.textContent = running ? '⏸ 暂停' : '▶ 继续';
      if (running) loop(); else cancelAnimationFrame(raf);
    };
    var speedBtn = document.getElementById('svSolarSpeed');
    speedBtn.onclick = function () { speed = speed >= 4 ? 1 : speed * 2; speedBtn.textContent = '⏩ 加速 ×' + speed; };
    showInfo(selected);
    loop();
    addCleanup(function () { running = false; cancelAnimationFrame(raf); });
  }

  // ================= 3. 光的传播与影子 =================
  function vizShadow(card) {
    card.innerHTML = '<div class="dr-top"><div><div class="dr-h">🌞 光的直线传播与影子</div><div class="dr-sub">拖动滑块改变太阳的高度角，看影子的长短怎样变化。</div></div><span class="dr-tag">光</span></div>'
      + '<div class="dr-viz-wrap"><div class="dr-viz-stage"><svg id="svShadow" viewBox="0 0 420 230" style="width:100%;max-width:460px;background:#eef6ff;border-radius:12px"></svg></div>'
      + '<div class="dr-viz-side"><label class="dr-sub" style="font-weight:700;color:var(--ink)">太阳高度角：<b id="svShAng" style="color:var(--p1)">45</b>°</label>'
      + '<input type="range" id="svShRange" class="dr-slider" min="20" max="80" step="1" value="45">'
      + '<div id="svShInfo" class="dr-feedback ok" style="margin-top:10px;font-size:13.5px"></div>'
      + '<div class="dr-sub" style="margin-top:8px">光在同种均匀介质中沿<b>直线</b>传播。光遇到不透明的物体被挡住，物体后面就形成影子。<br>太阳越高（高度角越大），影子越短；早晚太阳低，影子长；正午太阳高，影子最短。</div></div></div>';

    var svg = document.getElementById('svShadow');
    var range = document.getElementById('svShRange');
    var angEl = document.getElementById('svShAng');
    var info = document.getElementById('svShInfo');
    var px = 250, base = 195, top = 135, L = 130;

    function draw(a) {
      var rad = a * Math.PI / 180;
      var sx = px - Math.cos(rad) * L;
      var sy = top - Math.sin(rad) * L;
      var shadow = (base - top) / Math.tan(rad);
      var ex = px + shadow;
      var rays = '';
      for (var i = 0; i < 8; i++) {
        var ra = i * Math.PI / 4;
        rays += '<line x1="' + (sx + Math.cos(ra) * 15) + '" y1="' + (sy + Math.sin(ra) * 15) + '" x2="' + (sx + Math.cos(ra) * 22) + '" y2="' + (sy + Math.sin(ra) * 22) + '" stroke="#f59f00" stroke-width="2.5" stroke-linecap="round"/>';
      }
      svg.innerHTML =
        '<line x1="20" y1="' + base + '" x2="410" y2="' + base + '" stroke="#9aa7b8" stroke-width="3"/>'
        + '<text x="24" y="' + (base + 20) + '" font-size="12" fill="#6b6f83">地面</text>'
        + '<line x1="' + sx + '" y1="' + sy + '" x2="' + ex + '" y2="' + base + '" stroke="#f59f00" stroke-width="1.6" stroke-dasharray="5 4"/>'
        + rays
        + '<circle cx="' + sx + '" cy="' + sy + '" r="13" fill="#ffd23f" stroke="#f59f00" stroke-width="2"/>'
        + '<line x1="' + px + '" y1="' + base + '" x2="' + px + '" y2="' + top + '" stroke="#8a5a2b" stroke-width="7" stroke-linecap="round"/>'
        + '<circle cx="' + px + '" cy="' + top + '" r="5" fill="#c98a4b"/>'
        + '<line x1="' + px + '" y1="' + (base - 1) + '" x2="' + ex + '" y2="' + (base - 1) + '" stroke="rgba(20,30,60,.32)" stroke-width="7" stroke-linecap="round"/>'
        + '<text x="' + ((px + ex) / 2 - 24) + '" y="' + (base + 16) + '" font-size="12" fill="#2b2d42">影子 ' + (shadow / (base - top) * 100).toFixed(0) + '% 杆高</text>';
      angEl.textContent = a;
      if (a >= 70) info.innerHTML = '太阳很高 → 影子很短（像中午）。';
      else if (a <= 30) info.innerHTML = '太阳很低 → 影子很长（像清晨或傍晚）。';
      else info.innerHTML = '太阳高度角 <b>' + a + '°</b> → 影子比杆高约 <b>' + (shadow / (base - top)).toFixed(2) + ' 倍</b>。';
    }
    range.oninput = function () { draw(parseInt(range.value, 10)); };
    draw(45);
  }

  // ================= 4. 杠杆平衡 =================
  function vizLever(card) {
    card.innerHTML = '<div class="dr-top"><div><div class="dr-h">⚖️ 杠杆平衡</div><div class="dr-sub">左边固定：在 3 格处挂 2 个钩码。调右边挂几个、挂几格，看杠杆能不能平衡。</div></div><span class="dr-tag">工具与技术</span></div>'
      + '<div class="dr-viz-wrap"><div class="dr-viz-stage"><svg id="svLever" viewBox="0 0 420 230" style="width:100%;max-width:460px;background:#f7f9ff;border-radius:12px"></svg></div>'
      + '<div class="dr-viz-side">'
      + '<label class="dr-sub" style="font-weight:700;color:var(--ink)">右边挂 <b id="svLvN" style="color:var(--p1)">2</b> 个钩码</label>'
      + '<input type="range" id="svLvNRange" class="dr-slider" min="1" max="4" step="1" value="2">'
      + '<label class="dr-sub" style="font-weight:700;color:var(--ink);display:block;margin-top:6px">挂在离支点 <b id="svLvD" style="color:var(--p1)">3</b> 格</label>'
      + '<input type="range" id="svLvDRange" class="dr-slider" min="1" max="6" step="1" value="3">'
      + '<div id="svLvInfo" class="dr-feedback ok" style="margin-top:10px;font-size:13.5px"></div>'
      + '<div class="dr-sub" style="margin-top:8px">杠杆平衡条件：<b>动力 × 动力臂 = 阻力 × 阻力臂</b>（左边钩码数×格数 = 右边钩码数×格数）。</div></div></div>';

    var svg = document.getElementById('svLever');
    var nR = document.getElementById('svLvNRange'), dR = document.getElementById('svLvDRange');
    var nLab = document.getElementById('svLvN'), dLab = document.getElementById('svLvD');
    var info = document.getElementById('svLvInfo');
    var cx = 210, cy = 108, unit = 24;

    function draw() {
      var n = parseInt(nR.value, 10), d = parseInt(dR.value, 10);
      var L = 2 * 3, R = n * d;
      var diff = R - L;
      var ang = diff === 0 ? 0 : (diff > 0 ? 1 : -1) * Math.min(6, 2 + Math.abs(diff));
      var rad = ang * Math.PI / 180;
      function rot(px) { return { x: cx + (px - cx) * Math.cos(rad), y: cy + (px - cx) * Math.sin(rad) }; }
      var pL = rot(cx - 3 * unit), pR = rot(cx + d * unit);
      var hooks = '';
      function stack(p, num, color) {
        var h = '';
        for (var i = 0; i < num; i++) {
          var y = p.y + 10 + i * 15;
          h += '<line x1="' + p.x + '" y1="' + p.y + '" x2="' + p.x + '" y2="' + y + '" stroke="#6b6f83" stroke-width="2"/>';
          h += '<rect x="' + (p.x - 9) + '" y="' + y + '" width="18" height="13" rx="3" fill="' + color + '" stroke="rgba(0,0,0,.18)"/>';
        }
        return h;
      }
      hooks += stack(pL, 2, '#5b8def');
      hooks += stack(pR, n, '#f2994a');
      svg.innerHTML =
        '<rect x="40" y="40" width="340" height="170" fill="none"/>'
        + '<polygon points="' + cx + ',' + cy + ' 192,152 228,152" fill="#b6bdd0" stroke="#8e97ad" stroke-width="2"/>'
        + '<line x1="' + (cx - 168) + '" y1="' + cy + '" x2="' + (cx + 168) + '" y2="' + cy + '" stroke="#8a5a2b" stroke-width="8" stroke-linecap="round" transform="rotate(' + ang + ' ' + cx + ' ' + cy + ')"/>'
        + '<circle cx="' + cx + '" cy="' + cy + '" r="5" fill="#6b4a26"/>'
        + hooks
        + '<text x="' + (pL.x - 24) + '" y="' + (pL.y + 62) + '" font-size="12" fill="#5b8def">2 个</text>'
        + '<text x="' + (pR.x - 18) + '" y="' + (pR.y + 14 + n * 15 + 8) + '" font-size="12" fill="#f2994a">' + n + ' 个</text>';
      nLab.textContent = n; dLab.textContent = d;
      if (diff === 0) {
        info.innerHTML = '<b>✅ 平衡！</b><br>左边：2 × 3 = 6　右边：' + n + ' × ' + d + ' = ' + R + '<br>两边乘积相等，杠杆保持水平。';
      } else if (diff > 0) {
        info.innerHTML = '<b>右边下沉</b><br>左边：2 × 3 = 6　右边：' + n + ' × ' + d + ' = ' + R + '　（右边大 ' + diff + '）<br>把右边钩码往左移，或减少钩码试试。';
      } else {
        info.innerHTML = '<b>左边下沉</b><br>左边：2 × 3 = 6　右边：' + n + ' × ' + d + ' = ' + R + '　（左边大 ' + (-diff) + '）<br>把右边钩码往右移，或增加钩码试试。';
      }
    }
    nR.oninput = draw; dR.oninput = draw;
    draw();
  }

  // ================= 5. 光合作用 =================
  function vizPhoto(card) {
    card.innerHTML = '<div class="dr-top"><div><div class="dr-h">🌿 植物的光合作用</div><div class="dr-sub">点下面三个条件开关，看植物在什么情况下才能制造养分。</div></div><span class="dr-tag">生物与环境</span></div>'
      + '<div class="dr-viz-wrap"><div class="dr-viz-stage"><svg id="svPhoto" viewBox="0 0 420 250" style="width:100%;max-width:470px;background:#eef9ff;border-radius:12px"></svg>'
      + '<div class="dr-row" style="justify-content:center;margin-top:10px">'
      + '<button type="button" class="dr-chip on" id="svPhSun">☀️ 阳光</button>'
      + '<button type="button" class="dr-chip on" id="svPhWater">💧 水分</button>'
      + '<button type="button" class="dr-chip on" id="svPhCo2">🌬️ 二氧化碳</button>'
      + '</div></div>'
      + '<div class="dr-viz-side"><div id="svPhInfo" class="dr-feedback ok" style="font-size:13.5px"></div>'
      + '<div class="dr-sub" style="margin-top:8px"><b>光合作用公式：</b><br>二氧化碳 + 水 <span style="color:var(--gold);font-weight:800">—光能→</span> 氧气 + 淀粉（养分）<br><br>叶片里有叶绿体，能在阳光下把水和二氧化碳变成养分，同时放出氧气。缺少任何一个条件，光合作用都会停止。</div></div></div>';

    var st = { sun: true, water: true, co2: true };
    var svg = document.getElementById('svPhoto'), info = document.getElementById('svPhInfo');
    var bSun = document.getElementById('svPhSun'), bWater = document.getElementById('svPhWater'), bCo2 = document.getElementById('svPhCo2');

    function draw() {
      var on = st.sun && st.water && st.co2;
      var missing = [];
      if (!st.sun) missing.push('阳光');
      if (!st.water) missing.push('水分');
      if (!st.co2) missing.push('二氧化碳');
      var g = on ? '#2f9e44' : '#9bb8a0';
      var sunO = st.sun ? 1 : 0.28;
      var waterO = st.water ? 1 : 0.22;
      var co2O = st.co2 ? 1 : 0.22;
      var bubbles = '';
      if (on) {
        bubbles = '<circle class="o2dot" cx="196" cy="140" r="4" fill="#4dabf7" style="animation-delay:0s"/>'
          + '<circle class="o2dot" cx="226" cy="150" r="3.4" fill="#4dabf7" style="animation-delay:.9s"/>'
          + '<circle class="o2dot" cx="210" cy="130" r="3" fill="#4dabf7" style="animation-delay:1.7s"/>';
      }
      svg.innerHTML =
        '<defs>'
        + '<marker id="mkSun" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#f59f00"/></marker>'
        + '<marker id="mkGray" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#6b6f83"/></marker>'
        + '<marker id="mkWater" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#228be6"/></marker>'
        + '<marker id="mkBlue" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#1c7ed6"/></marker>'
        + '</defs>'
        + '<rect x="0" y="206" width="420" height="44" fill="#cba57a"/>'
        + '<line x1="0" y1="206" x2="420" y2="206" stroke="#a3c76a" stroke-width="4"/>'
        // 太阳
        + '<g style="opacity:' + sunO + '"><circle cx="56" cy="46" r="20" fill="#ffd23f" stroke="#f59f00" stroke-width="2"/>'
        + '<g stroke="#f59f00" stroke-width="3" stroke-linecap="round">'
        + '<line x1="56" y1="16" x2="56" y2="8"/><line x1="56" y1="84" x2="56" y2="76"/>'
        + '<line x1="26" y1="46" x2="18" y2="46"/><line x1="86" y1="46" x2="94" y2="46"/>'
        + '<line x1="35" y1="25" x2="29" y2="19"/><line x1="77" y1="67" x2="83" y2="73"/>'
        + '<line x1="77" y1="25" x2="83" y2="19"/><line x1="35" y1="67" x2="29" y2="73"/></g></g>'
        // 根与茎
        + '<path d="M210,206 C196,218 190,222 178,230 M210,206 C222,218 230,222 242,230 M210,206 L210,232" stroke="#b07d4b" stroke-width="4" fill="none" stroke-linecap="round" style="opacity:' + waterO + '"/>'
        + '<line x1="210" y1="206" x2="210" y2="112" stroke="' + g + '" stroke-width="7" stroke-linecap="round"/>'
        + '<ellipse cx="180" cy="156" rx="30" ry="13" transform="rotate(-24 180 156)" fill="' + g + '" opacity=".9"/>'
        + '<ellipse cx="240" cy="134" rx="30" ry="13" transform="rotate(24 240 134)" fill="' + g + '" opacity=".9"/>'
        + '<ellipse cx="182" cy="120" rx="26" ry="11" transform="rotate(-18 182 120)" fill="' + g + '" opacity=".8"/>'
        // 箭头：阳光（黄）
        + '<g style="opacity:' + (st.sun ? 1 : 0.25) + '"><line x1="78" y1="62" x2="168" y2="148" stroke="#f59f00" stroke-width="2.5" stroke-dasharray="5 4" marker-end="url(#mkSun)"/></g>'
        + '<text x="92" y="104" font-size="12" fill="#b26a00">光能</text>'
        // CO2 箭头
        + '<g style="opacity:' + (st.co2 ? 1 : 0.25) + '"><line x1="330" y1="88" x2="250" y2="128" stroke="#6b6f83" stroke-width="2.5" stroke-dasharray="5 4" marker-end="url(#mkGray)"/></g>'
        + '<text x="296" y="78" font-size="13" font-weight="700" fill="#495057">二氧化碳 CO₂</text>'
        // 水
        + '<g style="opacity:' + (st.water ? 1 : 0.25) + '"><line x1="120" y1="228" x2="184" y2="214" stroke="#228be6" stroke-width="2.5" stroke-dasharray="5 4" marker-end="url(#mkWater)"/></g>'
        + '<text x="70" y="236" font-size="13" font-weight="700" fill="#1864ab">水 H₂O</text>'
        // 氧气 + 淀粉
        + '<text x="268" y="174" font-size="13" font-weight="700" fill="#1c7ed6" style="opacity:' + (on ? 1 : 0.28) + '">氧气 O₂</text>'
        + '<line x1="236" y1="160" x2="278" y2="168" stroke="#1c7ed6" stroke-width="2" marker-end="url(#mkBlue)" style="opacity:' + (on ? 1 : 0.28) + '"/>'
        + '<text x="146" y="104" font-size="12" font-weight="700" fill="' + (on ? '#2b8a3e' : '#868e96') + '" text-anchor="middle">' + (on ? '制造淀粉（养分）' : '无法制造养分') + '</text>'
        + bubbles;
      if (on) {
        info.innerHTML = '<b>✅ 条件齐全，光合作用正在发生！</b><br>叶片吸收阳光、水分和二氧化碳，制造出淀粉（养分）并放出氧气。';
      } else {
        info.innerHTML = '<b>❌ 缺少：' + missing.join('、') + '</b><br>光合作用停止：植物不能制造养分（淀粉），也不会放出氧气。点上面的按钮补上条件再试。';
      }
      bSun.classList.toggle('on', st.sun);
      bWater.classList.toggle('on', st.water);
      bCo2.classList.toggle('on', st.co2);
    }
    bSun.onclick = function () { st.sun = !st.sun; draw(); };
    bWater.onclick = function () { st.water = !st.water; draw(); };
    bCo2.onclick = function () { st.co2 = !st.co2; draw(); };
    draw();
  }

  var VIZ = [
    { id: 'moon', label: '🌙 月相变化', render: vizMoon },
    { id: 'solar', label: '🪐 太阳系', render: vizSolar },
    { id: 'shadow', label: '🌞 光的传播与影子', render: vizShadow },
    { id: 'lever', label: '⚖️ 杠杆平衡', render: vizLever },
    { id: 'photo', label: '🌿 光合作用', render: vizPhoto }
  ];

  function renderViz(box) {
    var cur = 'moon';
    var localCleans = [];
    function runLocal() {
      while (localCleans.length) { try { localCleans.pop()(); } catch (e) {} }
    }

    function render() {
      runLocal();
      box.innerHTML = '<div class="dr-card" style="padding-bottom:16px"><div class="dr-top"><div><div class="dr-h">🔬 图形讲解 · 动手玩懂</div>'
        + '<div class="dr-sub" style="margin-top:4px">选一个知识点，拖动滑块或点一点图形，把抽象概念变成看得见的动画。</div></div></div>'
        + '<div class="dr-nav" style="margin:12px 0 0">' + VIZ.map(function (v) {
            return '<button type="button" class="dr-chip' + (v.id === cur ? ' on' : '') + '" data-v="' + v.id + '">' + v.label + '</button>';
          }).join('') + '</div></div>'
        + '<div class="dr-card" id="svCard"></div>';
      $$('[data-v]', box).forEach(function (b) {
        b.onclick = function () { cur = b.dataset.v; render(); };
      });
      var card = document.getElementById('svCard');
      var list = VIZ.filter(function (v) { return v.id === cur; });
      if (list.length) {
        var arr = collectCleanups(function () { list[0].render(card); });
        localCleans = localCleans.concat(arr);
      }
    }

    render();
    addCleanup(runLocal);
  }

  register('science', [
    { id: 'sci-viz', label: '🔬 图形讲解', render: renderViz }
  ]);
})();
  // ---------- 启动 ----------
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
