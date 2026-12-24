/* ============================================================
 * storage.js —— 龙高初小部五年级学习平台 统一数据层
 * 四科（语文/数学/英语/科学）共用一个 localStorage key，集中管理进度与错题。
 * 在用户提供的原始版本基础上，做了三点适配以便对接现有宝典：
 *   1) 错题对象额外保留 qid（题号索引或字符串ID），错题本才能回查原题渲染；
 *   2) OLD_KEYS 改为现有宝典真实使用的 key，首次加载自动迁移旧数据；
 *   3) 增加按 subject 统计、获取待复习错题等辅助方法（艾宾浩斯复习调度）。
 * 暴露到 window.PlatformStore，供各科目页面调用。
 * ============================================================ */
(function (global) {
  'use strict';

  const DB_KEY = 'lp_longgao_platform_v2';
  // 旧 key：升级时从这里迁移。原有宝典各科的错题/进度 key：
  const OLD_KEYS = [
    { key: 'wydb_wrong',      subject: 'chinese', type: 'wrong' },
    { key: 'wydb_quiz_done',  subject: 'chinese', type: 'done'  },
    { key: 'math_wrong',      subject: 'math',    type: 'wrong' },
    { key: 'math_quiz_done',  subject: 'math',    type: 'done'  },
    { key: 'eng_wrong',       subject: 'english', type: 'wrong' },
    { key: 'eng_quiz_done',   subject: 'english', type: 'done'  },
    // 兼容用户原注释里提到的通用旧 key
    { key: 'wrongQuestions',  subject: 'math',    type: 'wrong' },
    { key: 'mistakes',        subject: 'math',    type: 'wrong' },
    { key: 'progress',        subject: 'math',    type: 'done'  },
    { key: 'studyData',       subject: 'math',    type: 'raw'   }
  ];
  const SUBJECTS = ['chinese', 'math', 'english', 'science'];

  const DEFAULT_STATE = {
    version: 2,
    subjects: {
      chinese: { progress: 0, lastPracticeAt: null, wrong: [], done: {} },
      math:    { progress: 0, lastPracticeAt: null, wrong: [], done: {} },
      english: { progress: 0, lastPracticeAt: null, wrong: [], done: {} },
      science: { progress: 0, lastPracticeAt: null, wrong: [], done: {} }
    }
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function safeParse(s, d) { try { return JSON.parse(s) ?? d; } catch (e) { return d; } }
  function now() { return Date.now(); }

  function loadState() {
    let raw = null;
    try { raw = localStorage.getItem(DB_KEY); } catch (e) {}
    if (raw) {
      try {
        const st = JSON.parse(raw);
        if (st && st.version) return normalizeState(st);
      } catch (e) { console.warn('数据损坏，使用默认值'); }
    }
    // 首次迁移：从旧 key 里捞数据，捞不到就用默认
    const migrated = clone(DEFAULT_STATE);
    OLD_KEYS.forEach(m => {
      let v = null;
      try { v = localStorage.getItem(m.key); } catch (e) {}
      if (!v) return;
      try {
        const old = JSON.parse(v);
        if (m.type === 'wrong') {
          // 旧错题是「题号索引数组」或字符串ID数组
          if (Array.isArray(old)) {
            const s = getSubject(migrated, m.subject);
            old.forEach((item, i) => {
              const qid = (item && typeof item === 'object' && item.qid != null) ? item.qid
                        : (item && typeof item === 'object' && item.id != null) ? item.id
                        : item;
              s.wrong.push(normalizeWrong({ qid, question: (item && item.question) || '', createdAt: now() - i }, s.wrong.length));
            });
          }
        } else if (m.type === 'done') {
          // 旧进度是 {题号:{ok,n}} 的对象
          if (old && typeof old === 'object' && !Array.isArray(old)) {
            const sub = getSubject(migrated, m.subject);
            sub.done = old;
            sub.progress = Object.values(old).filter(d => d && d.ok).length;
          }
        }
        // type==='raw' 的 studyData 结构不确定，跳过以免污染
      } catch (e) {}
    });
    saveState(migrated);
    return migrated;
  }

  function normalizeState(st) {
    SUBJECTS.forEach(s => {
      if (!st.subjects[s]) st.subjects[s] = clone(DEFAULT_STATE.subjects[s]);
      const obj = st.subjects[s];
      if (!Array.isArray(obj.wrong)) obj.wrong = [];
      if (!obj.done || typeof obj.done !== 'object') obj.done = {};
      if (typeof obj.progress !== 'number') obj.progress = 0;
    });
    return st;
  }

  function saveState(state) {
    try {
      localStorage.setItem(DB_KEY, JSON.stringify(state));
      try {
        if (global && typeof global.dispatchEvent === 'function') {
          global.dispatchEvent(new CustomEvent('platform:state'));
        }
      } catch (e2) {}
      return true;
    }
    catch (e) { console.warn('保存失败', e); return false; }
  }

  function normalizeWrong(item, index) {
    return {
      id: item.id || `w_${Date.now()}_${index}`,
      qid: item.qid != null ? item.qid : (item.wid != null ? item.wid : null), // 回查原题用
      question: item.question || item.title || '未记录题目',
      answer: item.answer || '',
      userAnswer: item.userAnswer || '',
      mastered: !!item.mastered,
      reviewCount: item.reviewCount || 0,
      reviewStage: Math.min(5, Math.max(0, parseInt(item.reviewStage, 10) || 0)), // 已通过的复习阶段 0~5
      reviewFailStreak: Math.max(0, parseInt(item.reviewFailStreak, 10) || 0), // 连续复习未通过次数（>=2 触发 AI 讲解）
      lastReviewedAt: item.lastReviewedAt || null,
      nextReviewAt: item.nextReviewAt || Date.now(),
      rootCause: item.rootCause || null,
      tid: item.tid || null, // 知识点 topicId（变式题供给与根因标签来源）
      createdAt: item.createdAt || Date.now()
    };
  }

  function getSubject(state, subject) {
    return (state.subjects && state.subjects[subject]) || state.subjects.math;
  }

  // 新增/更新一条错题。按 qid 去重（未掌握的不重复加，但刷新作答信息）
  function addWrong(subject, item) {
    const state = loadState();
    const s = getSubject(state, subject);
    const incoming = normalizeWrong(item, s.wrong.length);
    const exists = s.wrong.find(w => w.qid != null && String(w.qid) === String(incoming.qid));
    if (exists) {
      // 再次做错：复习进度归零，今天重新排队
      exists.userAnswer = incoming.userAnswer || exists.userAnswer;
      exists.lastReviewedAt = now();
      exists.mastered = false;
      exists.reviewStage = 0;
      exists.nextReviewAt = now();
    } else {
      s.wrong.unshift(incoming);
    }
    s.lastPracticeAt = now();
    saveState(state);
    return exists || incoming;
  }

  function findWrong(subject, qid) {
    const state = loadState();
    const s = getSubject(state, subject);
    return s.wrong.find(w => String(w.qid) === String(qid)) || null;
  }

  // 间隔复习五阶段：1 / 3 / 7 / 14 / 30 天（走完第 5 阶段即视为已掌握）
  const REVIEW_STEPS = [1, 3, 7, 14, 30];
  // 复习通过一次：阶段 +1，并按阶段排下次复习时间
  function markMastered(subject, qid) {
    const state = loadState();
    const s = getSubject(state, subject);
    const w = s.wrong.find(x => String(x.qid) === String(qid));
    if (w) {
      const st = Math.min(REVIEW_STEPS.length, (w.reviewStage || 0) + 1);
      w.reviewStage = st;
      w.reviewCount = (w.reviewCount || 0) + 1;
      w.reviewFailStreak = 0;
      w.lastReviewedAt = now();
      w.mastered = st >= REVIEW_STEPS.length;
      w.nextReviewAt = now() + REVIEW_STEPS[st - 1] * 24 * 3600 * 1000;
      saveState(state);
    }
    return w || null;
  }
  // 复习没通过：退回上一阶段，今天立即重排
  function reviewFail(subject, qid) {
    const state = loadState();
    const s = getSubject(state, subject);
    const w = s.wrong.find(x => String(x.qid) === String(qid));
    if (w) {
      w.reviewStage = Math.max(0, (w.reviewStage || 0) - 1);
      w.mastered = false;
      w.reviewFailStreak = (w.reviewFailStreak || 0) + 1;
      w.lastReviewedAt = now();
      w.nextReviewAt = now();
      saveState(state);
    }
    return w || null;
  }
  // 下次复习什么时候（错题卡上显示）
  function reviewDueText(w) {
    if (!w) return '';
    if (w.mastered) return '已完成五轮复习，已掌握';
    const st = w.reviewStage || 0;
    const d = Math.ceil(((w.nextReviewAt || 0) - Date.now()) / 86400000);
    if (d <= 0) return '今天可复习（第 ' + (st + 1) + ' 阶段）';
    return d + ' 天后复习（第 ' + (st + 1) + ' 阶段）';
  }

  // 彻底移除一条错题（清空/纠错用）
  function removeWrong(subject, qid) {
    const state = loadState();
    const s = getSubject(state, subject);
    s.wrong = s.wrong.filter(x => String(x.qid) !== String(qid));
    saveState(state);
  }

  // 清空某科全部错题
  function clearWrong(subject) {
    const state = loadState();
    getSubject(state, subject).wrong = [];
    saveState(state);
  }

  // 记录一次作答进度
  function markDone(subject, qid, ok) {
    const state = loadState();
    const s = getSubject(state, subject);
    const cur = s.done[qid];
    if (!cur || !cur.ok) s.done[qid] = { ok: !!ok, n: (cur?.n || 0) + 1 };
    else if (!ok) s.done[qid] = { ok: false, n: cur.n + 1 };
    s.progress = Object.values(s.done).filter(d => d && d.ok).length;
    s.lastPracticeAt = now();
    saveState(state);
  }

  // 获取某科未掌握的错题 qid 列表（供错题本回查渲染）
  function getActiveWrongIds(subject) {
    const state = loadState();
    return getSubject(state, subject).wrong.filter(w => !w.mastered).map(w => w.qid);
  }

  function getStats(subject) {
    const state = loadState();
    const s = getSubject(state, subject);
    const pending = s.wrong.filter(w => !w.mastered && w.nextReviewAt <= Date.now()).length;
    return {
      pending,
      total: s.wrong.length,
      mastered: s.wrong.filter(w => w.mastered).length,
      progress: s.progress || 0,
      lastPracticeAt: s.lastPracticeAt
    };
  }

  function getAllStats() {
    const out = {};
    SUBJECTS.forEach(s => out[s] = getStats(s));
    return out;
  }

  function exportState() { return JSON.stringify(loadState(), null, 2); }

  function importState(json) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    if (!data.version) throw new Error('不是有效备份');
    const st = normalizeState(data);
    saveState(st);
    return st;
  }

  global.PlatformStore = {
    DB_KEY, OLD_KEYS, SUBJECTS,
    loadState, saveState, normalizeState, normalizeWrong, getSubject,
    addWrong, findWrong, markMastered, removeWrong, clearWrong, markDone,
    getActiveWrongIds, getStats, getAllStats, exportState, importState,
    REVIEW_STEPS, reviewFail, reviewDueText
  };

  // 兼容浏览器控制台与旧代码直接调用（例：loadState()、getStats('math').pending）
  global.loadState = loadState;
  global.saveState = saveState;
  global.getStats = getStats;
  global.getAllStats = getAllStats;
  global.getActiveWrongIds = getActiveWrongIds;
  global.exportState = exportState;
  global.importState = importState;
})(window);
