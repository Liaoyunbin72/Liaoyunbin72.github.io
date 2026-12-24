/* 一致性守护：确保 GitHub 仓库 learning-platform/ 是四科完整、可直接被 CloudBase 部署的唯一真源。
 * 任何一次提交若漏掉某一科页面、数据、检索库或云同步科目，直接失败，防止再次出现漏同步。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..', 'learning-platform');
const SUBJECTS = ['chinese', 'math', 'english', 'science'];
const errs = [];
const read = p => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch (e) { return null; } };

// 1) 页面与云同步脚本齐全
['index.html', 'cloud-sync.js', 'storage.js', 'data/meta.js', 'data/library.json', 'data/library.js'].forEach(f => {
  if (read(f) === null) errs.push('缺少文件: ' + f);
});
SUBJECTS.forEach(s => {
  const page = read(s + '.html');
  if (page === null) { errs.push('缺少科目页面: ' + s + '.html'); return; }
  // GitHub 版四科数据内嵌在页面中（const UNITS/CARDS/QUIZ）
  ['const UNITS', 'const CARDS', 'const QUIZ'].forEach(k => {
    if (!page.includes(k)) errs.push(s + '.html 缺少内嵌数据 ' + k);
  });
});

// 2) 云同步 / 存储 / 入口 三处科目列表都含四科
const checkSubjects = (f, needle) => {
  const t = read(f); if (!t) return;
  SUBJECTS.forEach(s => {
    if (!t.includes(needle.replace('{s}', s))) errs.push(f + ' 缺少科目 ' + s);
  });
};
// storage.js 与 cloud-sync.js 的 SUBJECTS 数组
SUBJECTS.forEach(s => {
  const st = read('storage.js') || '';
  const cs = read('cloud-sync.js') || '';
  if (!st.includes("'" + s + "'")) errs.push('storage.js SUBJECTS 缺少 ' + s);
  if (!cs.includes("'" + s + "'")) errs.push('cloud-sync.js SUBJECTS 缺少 ' + s);
  const meta = read('data/meta.js') || '';
  if (!meta.includes('"' + s + '"')) errs.push('data/meta.js 缺少 ' + s);
  const idx = read('index.html') || '';
  if (!idx.includes('card ' + s)) errs.push('index.html 缺少科目卡片 ' + s);
});

// 3) 四科页面都引用 cloud-sync.js，且数据键与 cloud-sync.js 一致
const cs = read('cloud-sync.js') || '';
const dbKey = (cs.match(/const DB_KEY\s*=\s*'([^']+)'/) || [])[1];
SUBJECTS.forEach(s => {
  const t = read(s + '.html') || '';
  if (!t.includes('src="cloud-sync.js"')) errs.push(s + '.html 未引用 cloud-sync.js');
  if (dbKey && !t.includes(dbKey)) errs.push(s + '.html 的 DB_KEY 与 cloud-sync.js 不一致');
});

// 4) 检索库覆盖四科且含科学内容
const libRaw = read('data/library.json');
if (libRaw) {
  let lib; try { lib = JSON.parse(libRaw); } catch (e) { errs.push('data/library.json 解析失败'); }
  if (lib) {
    SUBJECTS.forEach(s => {
      const n = lib.filter(x => x.subject === s).length;
      if (n < 100) errs.push('检索库科目 ' + s + ' 仅 ' + n + ' 条（异常偏少）');
    });
    console.log('检索库总数:', lib.length, '| 各科:', SUBJECTS.map(s => s + '=' + lib.filter(x => x.subject === s).length).join(' '));
  }
}

if (errs.length) {
  console.error('❌ 四科一致性校验失败：\n - ' + errs.join('\n - '));
  process.exit(1);
}
console.log('✅ 四科一致性校验通过：页面 / 数据 / 检索库 / 云同步全部齐全，可直接部署到 CloudBase。');
