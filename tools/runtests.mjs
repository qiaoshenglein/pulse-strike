// 一键测试（v9.10）：双击项目目录里的 test.bat（或者 node tools/runtests.mjs）
//   按 tools/test-plan.json 的步骤一个个跑，输出同时显示在窗口里、写进 tools/reports/test-log-latest.txt，
//   最后写一份汇总 tools/reports/test-summary-latest.md（每一步：通过没有、用了多久、报告文件、没通过的检查项）
//
//   test.bat            跑这一轮计划里的默认步骤（plan.default）
//   test.bat quick      只跑快的（plan.presets.quick）
//   test.bat all        全部步骤
//   test.bat api net    只跑指定的步骤（步骤 id 见 test.bat list）
//   test.bat list       列出所有步骤
//
// 测试计划每一轮由我（开发助手）更新：这一轮改了什么就测什么，manual 里写需要人眼看的地方
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, createWriteStream, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPORTS = join(ROOT, 'tools', 'reports');
mkdirSync(REPORTS, { recursive: true });
const plan = JSON.parse(readFileSync(join(ROOT, 'tools', 'test-plan.json'), 'utf8'));
const steps = plan.steps;
const byId = Object.fromEntries(steps.map(s => [s.id, s]));

// ---------- 选步骤 ----------
const args = process.argv.slice(2).map(a => a.toLowerCase());
if (args.includes('list') || args.includes('help') || args.includes('-h')) {
  console.log(`\n测试计划：${plan.title}\n`);
  for (const s of steps) console.log(`  ${s.id.padEnd(10)} ${s.name}${plan.default.includes(s.id) ? '' : '（默认不跑）'}`);
  console.log(`\n预设：${Object.entries(plan.presets || {}).map(([k, v]) => `${k} = ${v.join(' ')}`).join('；')}；all = 全部\n用法：test.bat [预设 或 步骤 id …]\n`);
  process.exit(0);
}
let pick = [];
for (const a of args) {
  if (a === 'all') pick.push(...steps.map(s => s.id));
  else if (plan.presets?.[a]) pick.push(...plan.presets[a]);
  else if (byId[a]) pick.push(a);
  else { console.log(`不认识「${a}」。可用的：${[...steps.map(s => s.id), ...Object.keys(plan.presets || {}), 'all'].join(' ')}`); process.exit(2); }
}
if (!pick.length) pick = plan.default;
pick = steps.map(s => s.id).filter(id => pick.includes(id));   // 按计划里的顺序、去重

// ---------- 准备 ----------
const stamp = (() => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`; })();
const logFile = join(REPORTS, 'test-log-latest.txt');
const logOut = createWriteStream(logFile, { encoding: 'utf8' });
const out = (s) => { process.stdout.write(s); logOut.write(s.replace(/\x1b\[[0-9;]*m/g, '')); };
const C = { g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, c: (s) => `\x1b[36m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m` };
const fmt = (ms) => ms < 60000 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.floor(ms / 60000)} 分 ${Math.round(ms / 1000) % 60} 秒`;
const line = '─'.repeat(64);

if (!existsSync(join(ROOT, 'node_modules'))) { out(C.r('没有 node_modules：先在项目目录运行 npm install\n')); process.exit(2); }
out(`\n${C.b('脉冲突击 · 一键测试')}  ${plan.title}\n${new Date().toLocaleString()} · Node ${process.version}\n要跑：${pick.map(id => byId[id].name).join(' → ')}\n`);

/** 把命令里的 vite 换成 node_modules 里的 vite（不经过 npm / shell，Windows 上中文参数和结束进程都更可靠） */
function resolveCmd(cmd) {
  const [bin, ...rest] = cmd;
  if (bin === 'node') return [process.execPath, rest];
  if (bin === 'vite') return [process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), ...rest]];
  return [bin, rest];
}
function killTree(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 已经退出 */ } }
}
function run(step) {
  return new Promise((resolve) => {
    const [exe, a] = resolveCmd(step.cmd);
    const child = spawn(exe, a, { cwd: ROOT, env: { ...process.env, FORCE_COLOR: '1' }, detached: process.platform !== 'win32' });
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');   // 中文跨两块数据时不会乱码
    child.stdout.on('data', out); child.stderr.on('data', out);
    let timedOut = false;
    const limit = (step.timeoutMin || 20) * 60000;
    const timer = setTimeout(() => { timedOut = true; out(C.r(`\n超过 ${step.timeoutMin || 20} 分钟，强制结束\n`)); killTree(child.pid); }, limit);
    child.on('error', (e) => { clearTimeout(timer); out(C.r(`启动失败：${e.message}\n`)); resolve({ code: -1, timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, timedOut }); });
  });
}
/** 这一步新生成的报告（文件名以 step.report 开头、修改时间在开始之后），读出结论行和没通过的检查项 */
function findReport(step, t0) {
  if (!step.report) return null;
  const files = readdirSync(REPORTS).filter(f => f.startsWith(step.report) && /\.(md|txt)$/.test(f) && !f.includes('latest'))
    .map(f => ({ f, t: statSync(join(REPORTS, f)).mtimeMs })).filter(x => x.t >= t0 - 2000).sort((a, b) => b.t - a.t);
  if (!files.length) return null;
  const text = readFileSync(join(REPORTS, files[0].f), 'utf8');
  const lines = text.split(/\r?\n/);
  const verdict = lines.find(l => /结论/.test(l))?.replace(/^[-*#\s]+/, '').trim() || '';
  const fails = lines.filter(l => /^\s*[-*]\s*❌/.test(l) || /error TS\d+/.test(l)).map(l => l.trim()).slice(0, 20);
  return { file: files[0].f, verdict, fails };
}

// ---------- 跑 ----------
const results = [];
const T0 = Date.now();
let blocked = '';
process.on('SIGINT', () => { out(C.y('\n按了 Ctrl+C：停止\n')); writeSummary(true); process.exit(130); });
for (const id of pick) {
  const step = byId[id];
  if (blocked) { results.push({ step, skipped: true, why: blocked }); continue; }
  out(`\n${C.c(line)}\n${C.b(`▶ ${step.name}`)}  ${C.y(step.cmd.join(' '))}\n${C.c(line)}\n`);
  const t0 = Date.now();
  const r = await run(step);
  const ms = Date.now() - t0, rep = findReport(step, t0);
  const ok = r.code === 0 && !r.timedOut;
  results.push({ step, ok, ms, code: r.code, timedOut: r.timedOut, rep });
  out(`\n${ok ? C.g('✔ 通过') : C.r('✘ 没通过')}  ${step.name} · ${fmt(ms)}${r.code !== 0 ? ` · 退出码 ${r.code}` : ''}${rep ? ` · 报告 tools/reports/${rep.file}` : ''}\n`);
  if (!ok && step.blocking) blocked = `前面「${step.name}」没通过`;
}

// ---------- 汇总 ----------
function writeSummary(aborted = false) {
  const pass = results.length === pick.length && results.every(r => r.ok);
  const L = [`# 一键测试汇总`, '', `- 计划：${plan.title}`, `- 时间：${new Date(T0).toLocaleString()} · 总用时 ${fmt(Date.now() - T0)} · Node ${process.version}`,
    `- 结论：${aborted ? '⏹ 中途停止' : pass ? '✅ 全部通过' : '❌ 有没通过的'}`, '', '| 步骤 | 结果 | 用时 | 报告 | 结论 |', '|---|---|---|---|---|'];
  for (const r of results) {
    if (r.skipped) { L.push(`| ${r.step.name} | ⏭ 跳过 | — | — | ${r.why} |`); continue; }
    L.push(`| ${r.step.name} | ${r.ok ? '✅' : r.timedOut ? '⏱ 超时' : '❌'} | ${fmt(r.ms)} | ${r.rep ? r.rep.file : '—'} | ${(r.rep?.verdict || (r.ok ? '' : `退出码 ${r.code}`)).replace(/\|/g, '/')} |`);
  }
  for (const id of pick) if (!results.some(r => r.step.id === id)) L.push(`| ${byId[id].name} | — 没跑 | — | — | |`);
  const fails = results.filter(r => !r.skipped && !r.ok);
  if (fails.length) {
    L.push('', '## 没通过的检查项');
    for (const r of fails) { L.push('', `### ${r.step.name}`); if (r.rep?.fails.length) L.push(...r.rep.fails.map(f => f.startsWith('-') ? f : `- ${f}`)); else L.push('- （报告里没有逐项结果，看 test-log-latest.txt 里这一步的输出）'); }
  }
  if (plan.manual?.length) L.push('', '## 需要人工看的（自动测试测不到）', '', '先双击 play.bat（会开服务器和网页），然后：', '', ...plan.manual.map((m, i) => `${i + 1}. ${m}`));
  L.push('', `完整输出：tools/reports/test-log-latest.txt`);
  const text = L.join('\n') + '\n';
  writeFileSync(join(REPORTS, `test-summary-${stamp}.md`), text, 'utf8');
  writeFileSync(join(REPORTS, 'test-summary-latest.md'), text, 'utf8');
  return { pass, text };
}
const { pass } = writeSummary();
out(`\n${C.c('═'.repeat(64))}\n${C.b('汇总')}  总用时 ${fmt(Date.now() - T0)}\n`);
for (const r of results) out(`  ${r.skipped ? C.y('⏭') : r.ok ? C.g('✔') : C.r('✘')} ${r.step.name.padEnd(18)} ${r.skipped ? C.y(r.why) : `${fmt(r.ms).padEnd(10)} ${r.rep?.verdict || ''}`}\n`);
const failed = results.filter(r => !r.skipped && !r.ok);
for (const r of failed) for (const f of (r.rep?.fails || []).slice(0, 6)) out(C.r(`      ${f}\n`));
if (plan.manual?.length) { out(`\n${C.b('还需要人工看')}（双击 play.bat）：\n`); plan.manual.forEach((m, i) => out(`  ${i + 1}. ${m}\n`)); }
out(`\n${pass ? C.g(C.b('✅ 全部通过')) : C.r(C.b('❌ 有没通过的'))}  汇总：tools/reports/test-summary-latest.md\n测完告诉我「测试完成」，我直接读报告。\n\n`);
logOut.end(() => process.exit(pass ? 0 : 1));
