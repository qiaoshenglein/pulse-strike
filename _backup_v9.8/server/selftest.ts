// M5a 验收：在 Node 里无画面跑自动测试员打战役，证明游戏规则在服务器上能完整运行、结果和浏览器一致
//   npm run server:selftest                          第 1–5 章，火花
//   npm run server:selftest -- --chapters 1,3 --hero egret --mirror
// 报告：tools/reports/server-selftest-时间.md / .json（格式和浏览器自动测试一样，多一节「服务器运行情况」）
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initHeadless, frame } from './headless';
import { run } from '../src/dev/autotest';
import { netEvents } from '../src/net/events';
import { HEROES, type HeroId } from '../src/heroes/defs';
import { realNow } from '../src/core/simclock';

// 项目根目录：从打包后的文件位置（server/dist/assets/）往上找 package.json
const ROOT = (() => { let d = dirname(fileURLToPath(import.meta.url)); for (let i = 0; i < 6; i++) { if (existsSync(join(d, 'package.json'))) return d; d = resolve(d, '..'); } return process.cwd(); })();
const argv = process.argv.slice(2);
const arg = (k: string, d: string) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const has = (k: string) => argv.includes('--' + k);

const chapters = arg('chapters', '1,2,3,4,5').split(',').map(Number).filter(n => n >= 1);
const hz = Math.min(120, Math.max(10, Number(arg('hz', '30')) || 30)), dt = 1 / hz;
const heroArg = arg('hero', 'spark') as HeroId, hero: HeroId = HEROES[heroArg] ? heroArg : 'spark';
const diffArg = arg('diff', 'normal'), difficulty = (['easy', 'normal', 'hard'].includes(diffArg) ? diffArg : 'normal') as 'easy' | 'normal' | 'hard';
const mode = arg('mode', 'human') === 'ideal' ? 'ideal' : 'human';
const maxMinutes = Number(arg('maxMinutes', '60')) || 60;
const log = (s: string) => console.log(`[server ${new Date().toLocaleTimeString()}] ${s}`);

// ---- 运行错误：同一条只记一次，统计次数 ----
const errs = new Map<string, number>();
const addErr = (e: unknown) => { const s = (e as any)?.stack ? String((e as any).stack).split('\n').slice(0, 4).join(' ← ') : String(e); errs.set(s, (errs.get(s) || 0) + 1); if (errs.get(s) === 1) log('运行错误：' + s.slice(0, 400)); };
process.on('uncaughtException', addErr);
process.on('unhandledRejection', addErr);
const origError = console.error; console.error = (...a: unknown[]) => { addErr(a.map(String).join(' ')); origError(...a); };

const t0 = realNow();
log(`加载游戏模块…`);
initHeadless();
const initMs = Math.round(realNow() - t0);
log(`初始化完成（${initMs}ms）。开始自动测试：第 ${chapters.join(', ')} 章 · 英雄 ${HEROES[hero].name} · ${hz}Hz 固定步长${has('mirror') ? ' · 镜像分身' : ''}`);

let done = false, report: any = null;
run({ chapters, speed: 1, mode, difficulty, render: false, mute: true, skipDialogue: true, hero, mirror: has('mirror'), maxMinutes }).then(r => { report = r; done = true; }, e => { addErr(e); done = true; });

// ---- 主循环：尽可能快地一帧接一帧跑；每 20ms 让出一次事件循环（真实计时器、测试员的 sleep 要在这里执行） ----
const frameMs: number[] = []; let frames = 0, slice0 = realNow(), lastLog = realNow();
const status = () => (globalThis as any).__autotest?.status?.();
while (!done) {
  const f0 = realNow();
  try { frame(dt); } catch (e) { addErr(e); }
  const ms = realNow() - f0; frames++; if (frameMs.length < 400000) frameMs.push(ms);
  await null;   // 让测试员的这一帧逻辑（动画帧回调之后的代码）跑完
  if (realNow() - slice0 > 20) { await new Promise(r => setTimeout(r, 0)); slice0 = realNow(); }
  if (realNow() - lastLog > 10000) {
    lastLog = realNow(); const s = status();
    if (s) log(`第 ${s.chapter} 章 · 步骤 ${s.step}/${s.steps}「${s.text || '…'}」· 游戏时间 ${Math.floor(s.gameSec / 60)}:${String(s.gameSec % 60).padStart(2, '0')} · 读档 ${s.retries} · 倒地 ${s.downs} · 卡住 ${s.stuck}`);
  }
  if (realNow() - t0 > (maxMinutes + 2) * 60000) { log('超时，停止。'); (globalThis as any).__autotest?.stop?.(); }
}

// ---- 报告 ----
const sorted = frameMs.slice().sort((a, b) => a - b), pct = (p: number) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] * 100) / 100 : 0;
const realSec = (realNow() - t0) / 1000, mem = process.memoryUsage();
const errList = [...errs].map(([s, n]) => n > 1 ? `${s}（×${n}）` : s);
const ev = Object.entries(netEvents.counts).sort((a, b) => b[1] - a[1]);
const serverInfo = {
  node: process.version, platform: `${process.platform} ${process.arch}`, hz, frames, initMs, realSec: Math.round(realSec),
  stepMsP50: pct(0.5), stepMsP95: pct(0.95), stepMsP99: pct(0.99), stepMsMax: pct(1),
  budgetMs: Math.round(1000 / hz * 10) / 10, heapMB: Math.round(mem.heapUsed / 1048576), rssMB: Math.round(mem.rss / 1048576),
  events: Object.fromEntries(ev),
};
const dir = join(ROOT, 'tools', 'reports'); mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
let code = 2;
if (report) {
  report.server = serverInfo;
  if (errList.length) report.errors = [...(report.errors || []), ...errList.map(e => '服务器：' + e)];
  report.ok = report.ok && !errList.length;
  const S = serverInfo;
  const md = String(report.markdown || '').replace('# 自动测试报告', '# 服务器自测报告（Node 无画面运行）') + [
    '', '## 服务器运行情况', '',
    `- 环境：Node ${S.node} · ${S.platform} · 固定步长 ${S.hz}Hz（每步预算 ${S.budgetMs}ms）`,
    `- 加载游戏模块 + 第一张地图：${S.initMs}ms；共 ${S.frames} 帧，真实用时 ${Math.floor(S.realSec / 60)}:${String(S.realSec % 60).padStart(2, '0')}`,
    `- 每帧模拟耗时：P50 ${S.stepMsP50}ms · P95 ${S.stepMsP95}ms · P99 ${S.stepMsP99}ms · 最长 ${S.stepMsMax}ms（最长一帧通常是换章节时构建地图）`,
    `- 内存：堆 ${S.heapMB}MB · 进程 ${S.rssMB}MB`,
    `- 收集到的事件（以后发给客户端播放 / 显示）：${ev.map(([k, n]) => `${k} ${n}`).join(' · ') || '无'}`,
    ...(errList.length ? ['', '### 服务器运行错误', ...errList.map(e => '- `' + e.slice(0, 500) + '`')] : []),
  ].join('\n');
  report.markdown = md;
  writeFileSync(join(dir, `server-selftest-${stamp}.md`), md, 'utf8');
  writeFileSync(join(dir, `server-selftest-${stamp}.json`), JSON.stringify(report, null, 2), 'utf8');
  console.log('\n' + md.split('\n').slice(0, 12).join('\n'));
  log(`报告：tools/reports/server-selftest-${stamp}.md`);
  code = report.ok ? 0 : 1;
} else {
  writeFileSync(join(dir, `server-selftest-${stamp}-errors.txt`), errList.join('\n\n') || '没有报告也没有错误信息', 'utf8');
  log(`没拿到报告。错误写在 tools/reports/server-selftest-${stamp}-errors.txt`);
}
process.exit(code);
