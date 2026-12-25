/* ============================================================
 * final.js —— 学习平台「期末冲刺」模块（五年级上册）
 * 依据 IMA 知识库课本 PDF（人教语文 / 北师大数学 / 沪教牛津英语）
 * 与平台已有题库整理：单元考点地图 → 必背必考 → 期末模拟卷 → 错题重练 → 考前 7 天打卡。
 * 依赖：data/final.js（window.__FINAL_DATA__）、storage.js、cloud-sync.js（AI 讲解）
 * ============================================================ */
(function () {
  'use strict';
  var DATA = window.__FINAL_DATA__;
  if (!DATA) return;
  var SUBJECT_ORDER = ['chinese', 'math', 'english', 'science'];
  var SUBJECT_CN = { chinese: '语文', math: '数学', english: '英语', science: '科学' };
  var ICONS = { chinese: '📖', math: '📐', english: '🔤', science: '🔬' };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function pickN(arr, n) { return shuffle(arr).slice(0, n); }
  function unitName(sub, uid) {
    var us = DATA.subjects[sub].units;
    for (var i = 0; i < us.length; i++) if (us[i].id === uid) return us[i].name;
    return uid || '';
  }
  function qKey(q) { return (q.q || '').slice(0, 40); }

  // ---------- 存储：挂在统一数据层 DB_KEY 的 final 字段，随 cloud-sync.js 自动云同步 ----------
  var DB_KEY = (window.PlatformStore && window.PlatformStore.DB_KEY) || 'lp_longgao_platform_v2';
  var FINAL_FIELD = 'final';
  var LEGACY_KEY = 'lp_final_v1';
  var PLAN_KEY = 'lp_final_plan_v1';
  function rootState() {
    var root = null;
    try { root = JSON.parse(localStorage.getItem(DB_KEY) || 'null'); } catch (e) {}
    if (!root || typeof root !== 'object' || !root.version || !root.subjects) {
      root = window.PlatformStore ? window.PlatformStore.loadState() : { version: 2, subjects: {} };
    }
    return root;
  }
  function saveStoreToRoot(st) {
    try {
      var root = rootState();
      root[FINAL_FIELD] = { wrongs: st.wrongs, best: st.best, plan: st.plan };
      localStorage.setItem(DB_KEY, JSON.stringify(root));
      return true;
    } catch (e) { return false; }
  }
  function loadStore() {
    var base = { wrongs: {}, best: {}, plan: {} };
    var migrated = false;
    try {
      var old = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
      if (old && typeof old === 'object') {
        if (old.wrongs && typeof old.wrongs === 'object') { base.wrongs = old.wrongs; migrated = true; }
        if (old.best && typeof old.best === 'object') { base.best = old.best; migrated = true; }
        localStorage.removeItem(LEGACY_KEY);
      }
      var oldPlan = JSON.parse(localStorage.getItem(PLAN_KEY) || 'null');
      if (oldPlan && typeof oldPlan === 'object') { base.plan = oldPlan; migrated = true; localStorage.removeItem(PLAN_KEY); }
    } catch (e) {}
    var f = rootState()[FINAL_FIELD];
    if (f && typeof f === 'object') {
      if (f.wrongs && typeof f.wrongs === 'object') base.wrongs = f.wrongs;
      if (f.best && typeof f.best === 'object') base.best = f.best;
      if (f.plan && typeof f.plan === 'object') base.plan = f.plan;
    }
    if (!base.wrongs || typeof base.wrongs !== 'object') base.wrongs = {};
    if (!base.best || typeof base.best !== 'object') base.best = {};
    if (!base.plan || typeof base.plan !== 'object') base.plan = {};
    var st = { wrongs: base.wrongs, best: base.best, plan: base.plan };
    if (migrated) saveStoreToRoot(st);
    return st;
  }
  var STORE = loadStore();
  function saveStore() { saveStoreToRoot(STORE); }
  function wrongsOf(sub) { if (!Array.isArray(STORE.wrongs[sub])) STORE.wrongs[sub] = []; return STORE.wrongs[sub]; }
  function addWrong(sub, item) {
    var list = wrongsOf(sub);
    var hit = null;
    for (var i = 0; i < list.length; i++) if (list[i].k === item.k) { hit = list[i]; break; }
    if (hit) {
      hit.n = (hit.n || 1) + 1; hit.at = Date.now(); hit.ans = item.ans; hit.from = item.from;
    } else {
      item.n = 1; item.at = Date.now();
      list.unshift(item);
    }
    if (list.length > 60) list.length = 60;
    saveStore();
  }
  function removeWrong(sub, k) {
    var list = wrongsOf(sub);
    var n = list.length;
    STORE.wrongs[sub] = list.filter(function (w) { return w.k !== k; });
    if (STORE.wrongs[sub].length !== n) saveStore();
  }
  function clearWrongs(sub) { STORE.wrongs[sub] = []; saveStore(); }

  function loadPlan() { return STORE.plan; }
  function savePlan(d) { STORE.plan = d; saveStore(); }

  // ---------- 判题 ----------
  function normAns(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/[，,。．、]/g, '')
      .replace(/[\s\-_]/g, '')
      .replace(/[()（）]/g, '')
      .trim();
  }
  function parseNum(v) {
    var s = String(v == null ? '' : v).replace(/[，,\s]/g, '').replace(/。/g, '.').trim();
    s = s.replace(/(平方厘米|平方分米|平方米|平方千米|立方厘米|立方分米|立方米|厘米|分米|毫米|千米|米|公顷|吨|千克|克|小时|分钟|度|元|角|分|个|只|人|天|秒|次|岁|棵|本|页|道|辆|张|件|升|毫升|°|cm²|cm2|m²|m2)/g, '');
    if (s.indexOf('/') > 0) {
      var p = s.split('/');
      var a = parseNum(p[0]), b = parseNum(p[1]);
      if (!isNaN(a) && !isNaN(b) && b !== 0) return a / b;
      return NaN;
    }
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    return parseFloat(s);
  }
  function checkFill(user, accepted) {
    var u = normAns(user);
    if (!u) return false;
    var un = parseNum(user);
    for (var i = 0; i < accepted.length; i++) {
      if (normAns(accepted[i]) === u) return true;
      var an = parseNum(accepted[i]);
      if (!isNaN(un) && !isNaN(an) && Math.abs(un - an) < 1e-6) return true;
    }
    return false;
  }
  function answerText(q, ans) {
    if (ans == null || ans === '') return '（未作答）';
    if (q.type === 'choice') {
      var i = Number(ans);
      return isNaN(i) ? String(ans) : String.fromCharCode(65 + i) + '. ' + (q.o[i] || '');
    }
    return String(ans);
  }
  function correctText(q) {
    if (q.type === 'choice') return String.fromCharCode(65 + q.a) + '. ' + (q.o[q.a] || '');
    return (q.a || []).join(' / ');
  }
  function gradeOne(q, ans) {
    if (q.type === 'choice') return ans === q.a;
    return checkFill(ans, q.a || []);
  }
  function gradeLabel(q) { return q.type === 'choice' ? '选择题' : '填空题'; }

  // ---------- AI 讲解 ----------
  function askAI(item) {
    if (window.PlatformCloud && window.PlatformCloud.aiExplain) {
      window.PlatformCloud.aiExplain({
        subject: currentSubject,
        knowledge: item.kn || unitName(currentSubject, item.u) || SUBJECT_CN[currentSubject],
        question: item.q,
        rootCause: '学生作答：' + answerText(item, item.ans) + '（参考答案：' + correctText(item) + '），请针对这个易错点讲清楚。'
      }, { subtitle: 'AI 老师针对这道期末题讲一讲，重点讲易错点' });
    } else {
      alert('AI 老师还没加载好，请刷新页面后再试');
    }
  }

  // ---------- 组卷 ----------
  function poolOf(sub) { return DATA.pools[sub]; }
  function arrOf(sub, type) {
    var p = poolOf(sub);
    return Array.isArray(p) ? p : (p[type] || []);
  }
  function tagType(qish) { if (qish.type) return qish.type; return qish.o ? 'choice' : 'fill'; }
  function buildPaper(sub, cfg) {
    var out = [];
    var parts = cfg.parts || [];
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      var type = part.type;
      if (type === 'choice' || type === 'fill') {
        var pool = arrOf(sub, type).filter(function (x) { return x.u === part.unit; });
        var picked = pickN(pool, part.n);
        for (var k = 0; k < picked.length; k++) out.push(prepQ(picked[k], type));
      } else if (type === 'fillPick') {
        // 从有填空题的单元里随机选 n 个单元，各抽 1 题
        var allF = arrOf(sub, 'fill');
        var units = [];
        for (var u = 0; u < allF.length; u++) {
          if (units.indexOf(allF[u].u) < 0) units.push(allF[u].u);
        }
        var chosenUnits = pickN(units, part.n);
        for (var c = 0; c < chosenUnits.length; c++) {
          var p2 = allF.filter(function (x) { return x.u === chosenUnits[c]; });
          if (p2.length) out.push(prepQ(pickN(p2, 1)[0], 'fill'));
        }
      } else if (type === 'spread') {
        // 每个单元先保证 1 题，再补足总数
        var all = arrOf(sub, 'choice');
        var byU = {};
        var us = [];
        for (var a = 0; a < all.length; a++) {
          var uid = all[a].u;
          if (!byU[uid]) { byU[uid] = []; us.push(uid); }
          byU[uid].push(all[a]);
        }
        var first = [];
        for (var b = 0; b < us.length; b++) {
          var arr = byU[us[b]];
          if (arr.length) first.push(arr[Math.floor(Math.random() * arr.length)]);
        }
        var chosen = first.slice();
        var chosenKeys = {};
        for (var c2 = 0; c2 < chosen.length; c2++) chosenKeys[qKey(chosen[c2])] = true;
        var rest = shuffle(all.filter(function (x) { return !chosenKeys[qKey(x)]; }));
        var need = Math.max(0, (part.n || 0) - chosen.slice(0, part.n || 16).length);
        chosen = chosen.slice(0, part.n || 16);
        if (chosen.length < (part.n || 16)) {
          chosen = chosen.concat(rest.slice(0, (part.n || 16) - chosen.length));
        }
        for (var d = 0; d < chosen.length; d++) out.push(prepQ(chosen[d], 'choice'));
      }
    }
    return out;
  }
  function prepQ(q, type) {
    return {
      u: q.u, q: q.q, e: q.e || '', kn: q.kn || '',
      type: type || (q.o ? 'choice' : 'fill'),
      o: q.o || null, a: q.a
    };
  }

  // ---------- 状态 ----------
  var currentSubject = 'chinese';
  var EXAM = null; // { subject, title, desc, questions[], answers[], idx, mode: 'mock'|'unit'|'wrong', finished:false, score, total }
  var PLAN = loadPlan();

  // ---------- 视图渲染 ----------
  function renderTabs() {
    var nav = $('#ftabs');
    nav.innerHTML = SUBJECT_ORDER.map(function (s) {
      var d = DATA.subjects[s];
      return '<button type="button" class="ftab' + (s === currentSubject ? ' on' : '') + '" data-sub="' + s + '">'
        + ICONS[s] + ' ' + esc(d.name) + '</button>';
    }).join('');
    $$('.ftab', nav).forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.sub === currentSubject) return;
        currentSubject = b.dataset.sub;
        EXAM = null;
        if (history.replaceState) { try { history.replaceState(null, '', '?subject=' + currentSubject); } catch (e) {} }
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
  }

  function renderScope() {
    var d = DATA.subjects[currentSubject];
    var best = STORE.best[currentSubject];
    $('#fscope').innerHTML =
      '<div class="sc-h"><span class="sc-ic">' + ICONS[currentSubject] + '</span><div>'
      + '<div class="sc-name">' + esc(d.name) + ' · 期末复习</div>'
      + '<div class="sc-book">📕 ' + esc(d.book) + '</div></div></div>'
      + '<div class="sc-scope">' + esc(d.scope) + '</div>'
      + '<div class="sc-note">' + esc(d.scopeNote) + '</div>'
      + (best ? '<div class="sc-best">🏆 最近一次模拟：' + best.score + ' / ' + best.total + '（' + Math.round(best.score / best.total * 100) + ' 分）</div>' : '');
  }

  function unitCard(u) {
    return '<article class="funit" data-unit="' + u.id + '">'
      + '<div class="funit-h"><span class="fnum">' + esc(u.name.split('·')[0].trim()) + '</span><span>' + esc(u.name.indexOf('·') >= 0 ? u.name.split('·')[1].trim() : u.name) + '</span></div>'
      + (u.texts && u.texts.length ? '<div class="ftexts">📚 ' + u.texts.map(esc).join('　·　') + '</div>' : '')
      + '<ul class="fpoints">' + (u.points || []).map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>'
      + (u.exams && u.exams.length ? '<div class="fexams"><b>常考题型</b>' + u.exams.map(function (x) { return '<span>' + esc(x) + '</span>'; }).join('') + '</div>' : '')
      + (u.trap ? '<div class="ftrap">⚠️ 易错提醒：' + esc(u.trap) + '</div>' : '')
      + '<div class="frow"><button type="button" class="fbtn ghost sm" data-unitquiz="' + u.id + '">🧩 练这个单元</button></div>'
      + '</article>';
  }

  function renderUnitMap() {
    var d = DATA.subjects[currentSubject];
    var box = $('#sec-unitmap');
    box.innerHTML = '<div class="sec-h"><h2>🗺️ 单元考点地图</h2><div class="sec-sub">先按课本单元顺序过一遍，把不熟的单元标出来，再用下方模拟卷检查。点“练这个单元”可随机抽题小测。</div></div>'
      + '<div class="funits">' + d.units.map(unitCard).join('') + '</div>';
    $$('[data-unitquiz]', box).forEach(function (b) {
      b.onclick = function () { startUnitQuiz(b.dataset.unitquiz); };
    });
  }

  function renderMemory() {
    var d = DATA.subjects[currentSubject];
    var box = $('#sec-memory');
    var tip = '';
    if (currentSubject === 'chinese') tip = '<div class="mtip">✍️ 默写想动笔练？<a href="chinese.html">去语文页</a> → 顶部「🧩 专项练习」→「字词默写 / 必背默写」，写错会自动进错词本。</div>';
    if (currentSubject === 'english') tip = '<div class="mtip">🔤 单词想练拼写？<a href="english.html">去英语页</a> → 顶部「🧩 专项练习」→「单词听写 / 单词认读」。</div>';
    if (currentSubject === 'math') tip = '<div class="mtip">🧮 公式记不住？<a href="math.html">去数学页</a> →「🧮 公式大全 / 🃏 速记卡」，还有「🧮 计算练习」随机出题。</div>';
    if (currentSubject === 'science') tip = '<div class="mtip">🔬 抽象概念看不清？<a href="science.html">去科学页</a> → 顶部「🧩 专项练习」→「🔬 图形讲解」有 5 个互动动画。</div>';
    box.innerHTML = '<div class="sec-h"><h2>📌 必背必考清单</h2><div class="sec-sub">考前背这些就够：古诗默写、核心公式、重点句型、核心概念。</div></div>'
      + tip
      + (d.memory || []).map(function (g) {
        return '<div class="fcard memcard"><div class="mem-h">' + esc(g.title) + '</div>'
          + g.items.map(function (it) {
            return '<div class="mem-item"><div class="mem-t">' + esc(it.t) + '</div><div class="mem-d">' + esc(it.d) + '</div></div>';
          }).join('') + '</div>';
      }).join('');
  }

  function renderPlan() {
    var d = DATA.subjects[currentSubject];
    var subPlan = PLAN[currentSubject] || [];
    var done = 0;
    for (var i = 0; i < d.plan.length; i++) if (subPlan[i]) done++;
    var box = $('#sec-plan');
    box.innerHTML = '<div class="sec-h"><h2>🗓️ 考前 7 天冲刺计划</h2><div class="sec-sub">每天 15–20 分钟，做完打个勾（登录学生账号后自动同步到云端）。已完成 <b id="planDone">' + done + '</b> / ' + d.plan.length + ' 天。</div></div>'
      + '<div class="fcard plancard">' + d.plan.map(function (t, idx) {
        return '<label class="plan-item' + (subPlan[idx] ? ' done' : '') + '"><input type="checkbox" data-plan="' + idx + '"' + (subPlan[idx] ? ' checked' : '') + '><span>' + esc(t) + '</span></label>';
      }).join('') + '</div>';
    $$('[data-plan]', box).forEach(function (cb) {
      cb.onchange = function () {
        var idx = Number(cb.dataset.plan);
        if (!PLAN[currentSubject]) PLAN[currentSubject] = [];
        PLAN[currentSubject][idx] = cb.checked;
        savePlan(PLAN);
        cb.parentNode.className = 'plan-item' + (cb.checked ? ' done' : '');
        var n = 0;
        for (var i = 0; i < d.plan.length; i++) if (PLAN[currentSubject][i]) n++;
        var el = $('#planDone'); if (el) el.textContent = n;
      };
    });
  }

  var _secCounter = 0;
  function renderPaperIntro() {
    var d = DATA.subjects[currentSubject];
    var paper = d.paper;
    var best = STORE.best[currentSubject];
    var wrongN = wrongsOf(currentSubject).length;
    $('#sec-paper').innerHTML =
      '<div class="sec-h"><h2>📝 期末模拟卷</h2><div class="sec-sub">每次随机组卷、做完自动批改，错题会进「本页错题」，还能点 AI 讲为什么错。</div></div>'
      + '<div class="fcard papercard">'
      + '<div class="paper-top"><div><div class="paper-title">' + esc(paper.title) + ' · ' + paper.count + ' 题</div>'
      + '<div class="paper-desc">' + esc(paper.desc) + '</div></div>'
      + '<div class="paper-meta"><span>⏱️ 建议 ' + paper.minutes + ' 分钟</span><span>🎯 满分 ' + paper.count + ' 分</span>'
      + (best ? '<span>🏆 最高 ' + best.score + '/' + best.total + '</span>' : '') + '</div></div>'
      + '<div class="paper-scope">📕 ' + esc(d.book) + '　|　' + esc(d.scope) + '</div>'
      + '<div class="frow" style="margin-top:14px">'
      + '<button type="button" class="fbtn" id="ptStart">▶️ 开始模拟卷</button>'
      + (wrongN ? '<button type="button" class="fbtn ghost" id="ptWrong">🔁 只练错题（' + wrongN + '）</button>' : '')
      + '</div></div>';
    var b1 = $('#ptStart'); if (b1) b1.onclick = function () { startMock(); };
    var b2 = $('#ptWrong'); if (b2) b2.onclick = function () { startWrongPractice(); };
  }

  function renderWrongs() {
    var list = wrongsOf(currentSubject);
    var box = $('#sec-wrongs');
    var countEl = $('#wcount');
    if (countEl) countEl.textContent = list.length ? '（' + list.length + '）' : '';
    var html = '<div class="sec-h"><h2>📕 本页错题</h2><div class="sec-sub">模拟卷和小测做错、或者填空没写对的题会收在这里（每科最多 60 题，登录学生账号后自动同步到云端）。</div></div>';
    if (!list.length) {
      html += '<div class="fcard emptycard">还没有错题。去做一套模拟卷或练一个单元，错题会自动出现在这里。</div>';
    } else {
      html += '<div class="fcard"><div class="frow"><button type="button" class="fbtn ghost sm" id="wPractice">🔁 全部重练（' + list.length + '）</button>'
        + '<button type="button" class="fbtn ghost sm" id="wClear">🗑️ 清空本页错题</button></div>'
        + '<div class="wlist">' + list.map(function (w, i) {
          return '<div class="witem" data-wk="' + i + '">'
            + '<div class="wq"><span class="wtag">' + esc(unitName(currentSubject, w.u)) + '</span>' + esc(w.q) + '</div>'
            + (w.o && w.type === 'choice' ? '<div class="wopts">' + w.o.map(function (o, oi) {
                return '<span class="' + (oi === w.a ? 'ok' : (oi === w.ans && w.ans !== w.a ? 'no' : '')) + '">' + String.fromCharCode(65 + oi) + '. ' + esc(o) + '</span>';
              }).join('') + '</div>' : '')
            + '<div class="wans">你的答案：<b class="no">' + esc(answerText(w, w.ans)) + '</b>　正确答案：<b class="ok">' + esc(correctText(w)) + '</b></div>'
            + (w.e ? '<div class="we">解析：' + esc(w.e) + '</div>' : '')
            + '<div class="frow" style="margin-top:6px"><button type="button" class="fbtn ghost sm" data-wai="' + i + '">✨ 讲讲为什么错</button>'
            + '<button type="button" class="fbtn ghost sm" data-wrm="' + w.k + '">✓ 已掌握，移除</button></div>'
            + '</div>';
        }).join('') + '</div></div>';
    }
    box.innerHTML = html;
    var bp = $('#wPractice'); if (bp) bp.onclick = function () { startWrongPractice(); };
    var bc = $('#wClear'); if (bc) bc.onclick = function () {
      if (!confirm('确定清空 ' + SUBJECT_CN[currentSubject] + ' 的本页错题吗？')) return;
      clearWrongs(currentSubject); renderAll();
    };
    $$('[data-wai]', box).forEach(function (b) {
      b.onclick = function () { askAI(list[Number(b.dataset.wai)]); };
    });
    $$('[data-wrm]', box).forEach(function (b) {
      b.onclick = function () { removeWrong(currentSubject, b.dataset.wrm); renderAll(); };
    });
  }

  function renderAll() {
    renderTabs();
    renderScope();
    renderUnitMap();
    renderMemory();
    if (!EXAM) renderPaperIntro();
    renderPlan();
    renderWrongs();
  }

  // ---------- 答题流程 ----------
  function startMock() {
    var d = DATA.subjects[currentSubject];
    var qs = buildPaper(currentSubject, d.paper);
    startExam({
      subject: currentSubject, mode: 'mock',
      title: d.paper.title, desc: d.paper.desc,
      questions: qs, answers: new Array(qs.length).fill(null), idx: 0
    });
  }
  function startUnitQuiz(uid) {
    var pool = poolOf(currentSubject);
    var arr = Array.isArray(pool) ? pool : (pool.choice || []).concat(pool.fill || []);
    var units = arr.filter(function (x) { return x.u === uid; });
    var picked = pickN(units, 8).map(function (q) { return prepQ(q, tagType(q)); });
    if (!picked.length) { alert('这个单元暂时没有题目'); return; }
    startExam({
      subject: currentSubject, mode: 'unit',
      title: unitName(currentSubject, uid) + ' · 随堂小测',
      desc: '从本单元题库随机抽取 ' + picked.length + ' 题，做完自动批改并收进错题。',
      questions: picked, answers: new Array(picked.length).fill(null), idx: 0
    });
  }
  function startWrongPractice() {
    var list = wrongsOf(currentSubject);
    if (!list.length) { alert('还没有错题，先做模拟卷吧'); return; }
    var picked = shuffle(list).slice(0, 20).map(function (w) {
      return prepQ({ u: w.u, q: w.q, o: w.o, a: w.a, e: w.e, kn: w.kn }, w.type);
    });
    startExam({
      subject: currentSubject, mode: 'wrong',
      title: '错题重练（' + picked.length + ' 题）',
      desc: '来自你的本页错题；做对后可以回到本页错题手动移除，或继续保留多练几遍。',
      questions: picked, answers: new Array(picked.length).fill(null), idx: 0
    });
  }
  function startExam(state) {
    state.finished = false; state.score = 0;
    EXAM = state;
    renderExam();
    var box = $('#sec-paper');
    if (box && box.scrollIntoView) { try { box.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { box.scrollIntoView(); } }
  }

  function examProgressHtml() {
    var n = EXAM.questions.length;
    var answered = 0;
    for (var i = 0; i < n; i++) if (EXAM.answers[i] != null && EXAM.answers[i] !== '') answered++;
    var cells = '';
    for (var j = 0; j < n; j++) {
      var a = EXAM.answers[j];
      var cls = 'sheet-num';
      if (a != null && a !== '') cls += ' done';
      if (j === EXAM.idx) cls += ' cur';
      cells += '<button type="button" class="' + cls + '" data-jump="' + j + '">' + (j + 1) + '</button>';
    }
    return '<div class="exam-top"><div class="exam-meta"><b>' + esc(EXAM.title) + '</b><span>' + (EXAM.mode === 'mock' ? '模拟卷' : EXAM.mode === 'unit' ? '单元小测' : '错题重练') + '</span></div>'
      + '<div class="exam-prog">已答 <b>' + answered + '</b> / ' + n + '</div></div>'
      + '<div class="sheet">' + cells + '</div>';
  }

  function renderExam() {
    if (!EXAM) return;
    var n = EXAM.questions.length;
    var idx = Math.min(EXAM.idx, n - 1);
    var q = EXAM.questions[idx];
    var ans = EXAM.answers[idx];
    var body = '';
    if (q.type === 'choice') {
      body = '<div class="qopts">' + q.o.map(function (o, oi) {
        var sel = ans === oi ? ' sel' : '';
        return '<button type="button" class="qopt' + sel + '" data-opt="' + oi + '"><span class="qopt-l">' + String.fromCharCode(65 + oi) + '</span><span>' + esc(o) + '</span></button>';
      }).join('') + '</div>';
    } else {
      body = '<input class="qfill" id="qFill" type="text" autocomplete="off" placeholder="在这里写答案（得数/词语），回车或点下一题" value="' + esc(ans == null ? '' : ans) + '">';
    }
    var html = '<div class="fcard examcard">'
      + examProgressHtml()
      + '<div class="qcard"><div class="qmeta"><span class="qtag">' + esc(unitName(EXAM.subject, q.u)) + '</span><span class="qtype">' + gradeLabel(q) + ' · 第 ' + (idx + 1) + ' / ' + n + ' 题</span></div>'
      + '<div class="qstem">' + esc(q.q) + '</div>' + body + '</div>'
      + '<div class="exam-foot"><button type="button" class="fbtn ghost" id="qPrev"' + (idx === 0 ? ' disabled' : '') + '>◀ 上一题</button>'
      + '<div class="foot-mid"><button type="button" class="fbtn ghost sm" id="qQuit">退出本轮</button></div>'
      + (idx < n - 1
        ? '<button type="button" class="fbtn" id="qNext">下一题 ▶</button>'
        : '<button type="button" class="fbtn" id="qSubmit">✅ 交卷批改</button>')
      + '</div></div>';
    $('#sec-paper').innerHTML = html;

    $$('[data-jump]').forEach(function (b) {
      b.onclick = function () { EXAM.idx = Number(b.dataset.jump); renderExam(); };
    });
    if (q.type === 'choice') {
      $$('.qopt').forEach(function (b) {
        b.onclick = function () {
          EXAM.answers[idx] = Number(b.dataset.opt);
          renderExam();
          if (EXAM.idx < n - 1) {
            setTimeout(function () { if (EXAM && EXAM.idx === idx && EXAM.answers[idx] != null) { EXAM.idx = idx + 1; renderExam(); } }, 260);
          }
        };
      });
    } else {
      var inp = $('#qFill');
      if (inp) {
        inp.focus();
        inp.oninput = function () { EXAM.answers[idx] = inp.value; updateSheetOnly(); };
        inp.onkeydown = function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            EXAM.answers[idx] = inp.value;
            if (idx < n - 1) { EXAM.idx = idx + 1; renderExam(); }
            else { submitExam(); }
          }
        };
      }
    }
    var bp = $('#qPrev'); if (bp) bp.onclick = function () { if (EXAM.idx > 0) { EXAM.idx--; renderExam(); } };
    var bn = $('#qNext'); if (bn) bn.onclick = function () {
      var cur = EXAM.questions[idx];
      if (cur.type === 'fill') { var i2 = $('#qFill'); if (i2) EXAM.answers[idx] = i2.value; }
      EXAM.idx = Math.min(n - 1, idx + 1); renderExam();
    };
    var bs = $('#qSubmit'); if (bs) bs.onclick = function () {
      var cur = EXAM.questions[idx];
      if (cur.type === 'fill') { var i2 = $('#qFill'); if (i2) EXAM.answers[idx] = i2.value; }
      submitExam();
    };
    var bq = $('#qQuit'); if (bq) bq.onclick = function () {
      if (!confirm('退出本轮？已作答的内容不会保存。')) return;
      EXAM = null; renderAll();
    };
  }
  function updateSheetOnly() {
    if (!EXAM) return;
    var n = EXAM.questions.length;
    var answered = 0, cells = '';
    for (var i = 0; i < n; i++) if (EXAM.answers[i] != null && EXAM.answers[i] !== '') answered++;
    var sheet = $('.sheet');
    if (sheet) {
      for (var j = 0; j < n; j++) {
        var b = sheet.children[j];
        if (!b) continue;
        var a = EXAM.answers[j];
        b.className = 'sheet-num' + ((a != null && a !== '') ? ' done' : '') + (j === EXAM.idx ? ' cur' : '');
      }
    }
    var prog = $('.exam-prog');
    if (prog) prog.innerHTML = '已答 <b>' + answered + '</b> / ' + n;
  }

  function submitExam() {
    var n = EXAM.questions.length;
    var unanswered = 0;
    for (var i = 0; i < n; i++) if (EXAM.answers[i] == null || EXAM.answers[i] === '') unanswered++;
    if (unanswered > 0 && !confirm('还有 ' + unanswered + ' 题没作答，确定交卷吗？')) return;

    var score = 0, results = [];
    for (var k = 0; k < n; k++) {
      var q = EXAM.questions[k];
      var a = EXAM.answers[k];
      var ok = gradeOne(q, a);
      if (ok) score++;
      results.push({ q: q, ans: a, ok: ok });
      if (!ok) {
        addWrong(EXAM.subject, {
          k: qKey(q), u: q.u, q: q.q, type: q.type, o: q.o, a: q.a, e: q.e, kn: q.kn,
          ans: a == null ? '' : a, from: EXAM.mode
        });
      }
    }
    var prev = STORE.best[EXAM.subject];
    if (!prev || score > prev.score) STORE.best[EXAM.subject] = { score: score, total: n, at: Date.now() };
    saveStore();
    EXAM.finished = true; EXAM.score = score; EXAM.results = results;
    renderScope();
    renderWrongs();
    renderResult();
  }

  function renderResult() {
    var n = EXAM.questions.length;
    var score = EXAM.score;
    var pct = Math.round(score / n * 100);
    var star = pct >= 90 ? '🏆 太棒了！' : pct >= 75 ? '👍 不错，再补错题就稳了' : pct >= 60 ? '💪 及格啦，把错题吃透' : '📚 先把考点地图和必背清单过一遍再来';
    var html = '<div class="fcard resultcard">'
      + '<div class="res-h"><div><div class="res-title">' + esc(EXAM.title) + ' · 成绩</div>'
      + '<div class="res-star">' + star + '</div></div>'
      + '<div class="res-score"><b>' + score + '</b><span>/ ' + n + '</span><em>' + pct + ' 分</em></div></div>'
      + '<div class="res-bar"><i style="width:' + pct + '%"></i></div>'
      + '<div class="frow"><button type="button" class="fbtn" id="resAgain">🔁 再来一套</button>'
      + '<button type="button" class="fbtn ghost" id="resWrongOnly">🎯 只练这次错的</button>'
      + '<button type="button" class="fbtn ghost" id="resBack">返回模拟卷</button></div>'
      + '<div class="res-list">' + EXAM.results.map(function (r, i) {
        var q = r.q;
        return '<div class="res-item ' + (r.ok ? 'ok' : 'no') + '">'
          + '<div class="res-q"><span class="res-mark">' + (r.ok ? '✓' : '✗') + '</span><span class="wtag">' + esc(unitName(EXAM.subject, q.u)) + '</span>' + (i + 1) + '. ' + esc(q.q) + '</div>'
          + (q.type === 'choice' && q.o ? '<div class="res-opts">' + q.o.map(function (o, oi) {
              var cls = oi === q.a ? 'ok' : (oi === r.ans && !r.ok ? 'no' : '');
              return '<span class="' + cls + '">' + String.fromCharCode(65 + oi) + '. ' + esc(o) + '</span>';
            }).join('') + '</div>' : '')
          + (r.ok ? '' : '<div class="res-ans">你的答案：<b class="no">' + esc(answerText(q, r.ans)) + '</b>　正确答案：<b class="ok">' + esc(correctText(q)) + '</b></div>')
          + (q.e ? '<div class="res-e">解析：' + esc(q.e) + '</div>' : '')
          + (r.ok ? '' : '<div class="frow" style="margin-top:6px"><button type="button" class="fbtn ghost sm" data-rai="' + i + '">✨ 讲讲为什么错</button></div>')
          + '</div>';
      }).join('') + '</div></div>';
    $('#sec-paper').innerHTML = html;
    var ba = $('#resAgain'); if (ba) ba.onclick = function () {
      if (EXAM.mode === 'unit') { var u = EXAM.questions[0].u; EXAM = null; startUnitQuiz(u); }
      else if (EXAM.mode === 'wrong') { EXAM = null; startWrongPractice(); }
      else { EXAM = null; startMock(); }
    };
    var bw = $('#resWrongOnly'); if (bw) bw.onclick = function () {
      var wrongList = EXAM.results.filter(function (r) { return !r.ok; });
      if (!wrongList.length) { alert('全对，没有错题啦 🎉'); return; }
      var picked = wrongList.map(function (r) { return prepQ(r.q, r.q.type); });
      startExam({ subject: EXAM.subject, mode: 'wrong', title: '这次错的 ' + picked.length + ' 题', desc: '只重练刚才做错的题，做对后再回错题本移除。', questions: picked, answers: new Array(picked.length).fill(null), idx: 0 });
    };
    var bb = $('#resBack'); if (bb) bb.onclick = function () { EXAM = null; renderAll(); };
    $$('[data-rai]').forEach(function (b) {
      b.onclick = function () {
        var r = EXAM.results[Number(b.dataset.rai)];
        if (r) askAI({ q: r.q.q, u: r.q.u, kn: r.q.kn, type: r.q.type, o: r.q.o, a: r.q.a, ans: r.ans });
      };
    });
    window.scrollTo({ top: Math.max(0, $('#sec-paper').offsetTop - 20), behavior: 'smooth' });
  }

  // ---------- 云端数据拉回后刷新视图 ----------
  function syncFromCloud() {
    var f = rootState()[FINAL_FIELD];
    if (!f || typeof f !== 'object') return;
    var cur = JSON.stringify({ wrongs: STORE.wrongs, best: STORE.best, plan: STORE.plan });
    var inc = JSON.stringify({ wrongs: f.wrongs || {}, best: f.best || {}, plan: f.plan || {} });
    if (cur === inc) return;
    STORE.wrongs = f.wrongs || {}; STORE.best = f.best || {}; STORE.plan = f.plan || {};
    PLAN = STORE.plan;
    renderAll();
  }
  window.addEventListener('platform:state', syncFromCloud);

  // ---------- 初始化 ----------
  function init() {
    var m = /[?&]subject=([a-z]+)/.exec(location.search || '');
    if (m && DATA.subjects[m[1]]) currentSubject = m[1];
    renderAll();
    // 子导航锚点平滑滚动
    $$('.subnav a').forEach(function (a) {
      a.onclick = function (e) {
        var id = a.getAttribute('href').slice(1);
        var el = document.getElementById(id);
        if (el) { e.preventDefault(); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      };
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
