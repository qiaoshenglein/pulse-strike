// 联网自动测试（M5b）：启动联网服务器 + 开发服务器 → 开 N 个无头浏览器页面（测试机器人）→ 自动建房、加入、开局、乱走 → 统计同步情况
//
//   npm run nettest                                       3 人（火花 / 铁砧 / 白鹭），第 1 章，跑 90 秒：机器人走动、开枪、放技能，服务器每 20 秒给所有人充满终极
//   npm run nettest -- --players 3 --chapter 4 --seconds 120
//   npm run nettest -- --lag 150 --loss 2                 人为加 150 毫秒往返延迟、2% 丢包（加 --jitter 30 再加抖动）
//   npm run nettest -- --heroes anvil,egret --headed      指定英雄；--headed 打开浏览器窗口在旁边看
//   npm run nettest -- --enemies 10                       服务器一直保持场上有 10 个敌人（默认 6；0 = 只有剧情里的敌人），测敌人同步
//   默认还会测：第 30 秒让机器人2 掉线、15 秒后重连（--no-test-drop 关掉）；再开一个房间看是不是独立的进程（--no-test-rooms 关掉）
//   npm run nettest -- --campaign                         联网战役测试：3 个机器人一起打通第 1–5 章（机器人用单机自动测试员的做任务逻辑；
//                                                          服务器打完一章自动开下一章，同一步卡住 240 秒协助一次）。--campaign 1,3 只打这几章；--timeout 120 整个测试的上限（分钟）
//
//   npm run nettest -- --pvp                              PVP 对战测试：4 个机器人在零点竞技场互相开枪（没有 AI 敌人，机器人以其他真人为目标），
//                                                          默认测 75 秒，报告里有击杀/死亡比分表；--players 改人数；--pvp --seconds 300 测完整的一局（20 杀或 8 分钟封顶）
//
// 怎么看快照少 / 间隔长的原因：报告里同时列出「服务器发了几个、主循环有没有醒晚」和「浏览器页面有没有卡住」
// 报告：tools/reports/nettest-时间.md / .json。退出码：通过 0，有问题 1，测试本身没能跑起来 2
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k) => argv.includes('--' + k);
const HEROES = ['spark', 'anvil', 'raven', 'egret'];
const campRaw = argv.includes('--campaign') ? arg('campaign', '1,2,3,4,5') : '';
const CAMP = campRaw.split(',').map(Number).filter(n => n >= 1 && n <= 5);
const PVP = flag('pvp');
const opt = {
  pvp: PVP,
  players: Math.min(4, Math.max(1, Number(arg('players', PVP ? '4' : '3')) || (PVP ? 4 : 3))), chapter: CAMP[0] || Math.max(1, Number(arg('chapter', '1')) || 1), seconds: CAMP.length ? (Number(arg('timeout', '90')) || 90) * 60 : Math.max(10, Number(arg('seconds', PVP ? '75' : '90')) || 90), testUlt: CAMP.length ? flag('test-ult') : !flag('no-test-ult'),
  enemies: Math.max(0, Number(arg('enemies', (CAMP.length || PVP) ? '0' : '6')) || 0), lag: Number(arg('lag', '0')) || 0, jitter: Number(arg('jitter', '0')) || 0, loss: Number(arg('loss', '0')) || 0, diff: arg('diff', 'normal'),
  port: Number(arg('port', '8090')), vitePort: Number(arg('vite-port', '5198')), headed: flag('headed'), render: flag('render') || flag('headed'),
  browser: arg('browser', process.platform === 'win32' ? 'msedge' : 'chrome'),
  testDown: Number(arg('test-down', CAMP.length ? '75' : '0')) || 0,
  // PVP：断线接管还没实现（已知限制），跳过掉线/重连测试，避免对着一个没做的功能误报失败；多房间测试和模式无关，照常测
  testDrop: !flag('no-test-drop') && !CAMP.length && !PVP, testRooms: !flag('no-test-rooms') && !CAMP.length,   // 战役测试默认每 75 秒把一个真人打倒（测扶起 / 观战）；--test-down 0 关掉
};
if (!PVP && opt.chapter < 3 && opt.players > 3) { console.log('第 1–2 章只有 3 个英雄可选（渡鸦第 3 章登场），机器人改成 3 个'); opt.players = 3; }
const heroArg = arg('heroes', '').split(',').filter(h => HEROES.includes(h));
opt.heroes = Array.from({ length: opt.players }, (_, i) => heroArg[i] || (PVP ? HEROES : opt.chapter < 3 ? ['spark', 'anvil', 'egret', 'spark'] : ['spark', 'anvil', 'egret', 'raven'])[i]);

const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let chromium;
try { ({ chromium } = await import('playwright-core')); } catch { console.error('找不到 playwright-core。先运行：npm install'); process.exit(2); }
if (!existsSync(join(ROOT, 'server', 'dist', 'boot.js'))) { console.error('没有服务器构建：先运行 npm run server:build（npm run nettest 会自动先构建）'); process.exit(2); }

// ---- 1. 联网服务器 ----
log(`启动联网服务器（端口 ${opt.port}${opt.lag || opt.loss || opt.jitter ? `，模拟延迟 ${opt.lag}ms / 抖动 ${opt.jitter}ms / 丢包 ${opt.loss}%` : ''}）…`);
const srvLog = [];
const srv = spawn(process.execPath, ['server/dist/boot.js', '--serve', '--port', String(opt.port), '--lag', String(opt.lag), '--jitter', String(opt.jitter), '--loss', String(opt.loss), '--test-enemies', String(opt.enemies), ...(opt.testUlt ? ['--test-ult'] : []), ...(CAMP.length ? ['--test-chapters', CAMP.join(','), '--step-timeout', arg('step-timeout', '240')] : []), ...(opt.testDown ? ['--test-down', String(opt.testDown)] : [])], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
let srvReady = false, srvExit = null;
const onSrv = (b) => { for (const l of String(b).split(/\r?\n/)) if (l.trim()) { srvLog.push(l); if (srvLog.length > 400) srvLog.shift(); if (l.includes('联网服务器已启动')) srvReady = true; if (/错误|出错|Error/.test(l) || l.includes('房间') || l.includes('进入') || l.includes('开始')) log('  [服务器]', l.replace(/^\[server [^\]]*\]\s*/, '')); } };
srv.stdout.on('data', onSrv); srv.stderr.on('data', onSrv);
srv.on('exit', (code) => { srvExit = code; });
for (let i = 0; i < 300 && !srvReady && srvExit === null; i++) await sleep(100);
if (!srvReady) { console.error('联网服务器没能启动：\n' + srvLog.slice(-20).join('\n')); srv.kill(); process.exit(2); }

// ---- 2. 开发服务器 + 浏览器 ----
const vite = await createServer({ root: ROOT, logLevel: 'warn', server: { host: '127.0.0.1', port: opt.vitePort, strictPort: false } });
await vite.listen();
const base = vite.resolvedUrls?.local?.[0] || `http://127.0.0.1:${opt.vitePort}/`;
const launchArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
let browser = null;
for (const ch of [opt.browser, opt.browser === 'msedge' ? 'chrome' : 'msedge']) {
  try { browser = await chromium.launch({ channel: ch, headless: !opt.headed, args: launchArgs }); log(`浏览器：${ch}${opt.headed ? '（有窗口）' : '（无头）'}`); break; }
  catch (e) { log(`启动 ${ch} 失败：${String(e.message || e).split('\n')[0]}`); }
}
async function cleanup() { try { await browser?.close(); } catch { /* 忽略 */ } try { await vite.close(); } catch { /* 忽略 */ } srv.kill(); }
if (!browser) { console.error('Edge 和 Chrome 都启动不了。'); await cleanup(); process.exit(2); }

const wsUrl = `ws://127.0.0.1:${opt.port}/ws`;
const errors = [];
const pages = [];
async function openPage(i, extra) {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });   // 每个机器人单独一个浏览器环境（有窗口时各开一个窗口，不会因为在后台标签页而停下）
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { const s = `机器人${i + 1}：${String(e.message || e)}`; errors.push(s); log('页面错误：', s.split('\n')[0]); });
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('Failed to load resource')) return;   // 文件加载失败由下面的 response 记录（带地址）
    if (t.startsWith('[net]') || m.type() === 'error') log(`  [机器人${i + 1}]`, t.split('\n')[0]);
    if (m.type() === 'error') errors.push(`机器人${i + 1} 控制台：${t.slice(0, 300)}`);
  });
  page.on('response', (r) => { if (r.status() >= 400 && !/favicon\.ico$/.test(r.url())) { const s = `机器人${i + 1}：${r.status()} ${r.url()}`; errors.push(s); log('加载失败：', s); } });
  const qs = new URLSearchParams({ net: '1', server: wsUrl, name: `机器人${i + 1}`, hero: opt.heroes[i], bot: '1', ...(CAMP.length ? { campaign: '1' } : {}), ...(opt.pvp ? { pvp: '1' } : {}), ...extra });
  if (!opt.render) qs.set('render', '0');
  await page.goto(`${base}?${qs}`, { waitUntil: 'load' });
  pages.push(page); return page;
}
const evalStats = (p) => p.evaluate(() => window.__net?.stats?.() ?? null).catch(() => null);

log(`打开机器人1（房主，${opt.heroes[0]}）…`);
const host = await openPage(0, { create: '1', chapter: String(opt.chapter), expect: String(opt.players), diff: opt.diff });
let room = '';
for (let i = 0; i < 300 && !room; i++) { await sleep(200); const s = await evalStats(host); room = s?.room || ''; }
if (!room) { console.error('房主没能创建房间。服务器日志：\n' + srvLog.slice(-15).join('\n')); await cleanup(); process.exit(2); }
log(`房间 ${room}`);
for (let i = 1; i < opt.players; i++) { log(`打开机器人${i + 1}（${opt.heroes[i]}）…`); await openPage(i, { join: room }); }

// ---- 3. 等所有人进游戏 ----
const t0 = Date.now();
let ready = false;
while (Date.now() - t0 < 180000) {
  const ss = await Promise.all(pages.map(evalStats));
  if (ss.every(s => s && s.role === 'client' && s.mode === 'play' && s.snaps > 5)) { ready = true; break; }
  await sleep(1000);
}
if (!ready) {
  const ss = await Promise.all(pages.map(evalStats));
  console.error('有机器人没能进入游戏：' + JSON.stringify(ss.map(s => s && { status: s.status, role: s.role, mode: s.mode, snaps: s.snaps })));
  console.error('服务器日志：\n' + srvLog.slice(-15).join('\n'));
  await cleanup(); process.exit(2);
}
log(CAMP.length ? `全部进入游戏（${Math.round((Date.now() - t0) / 1000)} 秒），开始打第 ${CAMP.join(', ')} 章（上限 ${Math.round(opt.seconds / 60)} 分钟）…` : `全部进入游戏（${Math.round((Date.now() - t0) / 1000)} 秒），开始测 ${opt.seconds} 秒…`);
await sleep(2000);   // 先等 2 秒（开局加载地图时消息会积压），再清零统计开始正式计时
await Promise.all([...pages.map(p => p.evaluate(() => window.__net?.resetStats?.()).catch(() => {})), fetch(`http://127.0.0.1:${opt.port}/stats/reset`).catch(() => {})]);
const enemyErr = [], enemyState = { same: 0, total: 0, diff: {} }; let enemyMaxSeen = 0;

// ---- 4. 采样 ----
const samples = [];   // { t, pages: [stats], srv }
const viewErr = {};   // 'A→B' -> [误差]
const travel = pages.map(() => 0), lastPos = pages.map(() => null);
const tStart = Date.now();
const DROP = { at: 30, back: 45, i: Math.min(1, pages.length - 1), done: false, rejoined: false, srvAi: false, backPlay: false, hidden: false };
const ROOMS = { checked: false, two: false, pids: [], closed: false, page: null, t: 0 };
const CHAT = { sent: false };
while (Date.now() - tStart < opt.seconds * 1000) {
  await sleep(1000);
  const el = (Date.now() - tStart) / 1000;
  // ---- 掉线 / 重连测试 ----
  if (opt.testDrop && pages.length > 1 && !DROP.done && el >= DROP.at) { DROP.done = true; log(`  测试：机器人${DROP.i + 1} 掉线`); await pages[DROP.i].evaluate(() => window.__net?.drop?.()).catch(() => {}); }
  if (opt.testDrop && DROP.done && !DROP.rejoined && el >= DROP.back) { DROP.rejoined = true; log(`  测试：机器人${DROP.i + 1} 重连`); await pages[DROP.i].evaluate(() => window.__net?.rejoin?.()).catch(() => {}); }
  // ---- 聊天测试（v9.10）：每个机器人在对局中发一条，最后检查每个人都收到了所有人的 ----
  if (!CHAT.sent && el >= 20) { CHAT.sent = true; log('  测试：每个机器人发一条聊天'); await Promise.all(pages.map((p, i) => p.evaluate((s) => window.__net?.chat?.(s), `测试聊天 ${i + 1}：你好`).catch(() => {}))); }
  // ---- 多房间测试：再开一个页面建房间，看房间列表里是不是两个不同的进程；然后关掉它，看那个房间会不会自己关 ----
  if (opt.testRooms && !ROOMS.page && el >= 8) {
    ROOMS.t = el; const ctx = await browser.newContext(); ROOMS.page = await ctx.newPage();
    await ROOMS.page.goto(`${base}?${new URLSearchParams({ net: '1', server: wsUrl, name: '路人', create: '1', render: '0', expect: '9' })}`, { waitUntil: 'load' }).catch(() => {});
  }
  if (opt.testRooms && ROOMS.page && !ROOMS.checked && el >= ROOMS.t + 6) {
    ROOMS.checked = true;
    const R = await fetch(`http://127.0.0.1:${opt.port}/rooms`).then(r => r.json()).catch(() => null);
    ROOMS.pids = (R?.rooms || []).map(x => x.pid); ROOMS.two = (R?.rooms || []).length >= 2 && new Set(ROOMS.pids).size >= 2;
    log(`  测试：房间列表 ${JSON.stringify((R?.rooms || []).map(x => ({ code: x.code, pid: x.pid, state: x.state, n: x.players.length })))}`);
    await ROOMS.page.context().close().catch(() => {});
  }
  // 所有页面和服务器同时取一次（时间差尽量小，比较敌人位置才有意义）
  const [srvStats, ...ss] = await Promise.all([fetch(`http://127.0.0.1:${opt.port}/stats`).then(r => r.json()).catch(() => null), ...pages.map(evalStats)]);
  if (srvStats?.enemyList) {
    const srvE = new Map(srvStats.enemyList.map(e => [e[0], e])); enemyMaxSeen = Math.max(enemyMaxSeen, srvE.size);
    for (const s of ss) for (const [nid, x, z, st] of (s?.enemies || [])) {
      const e = srvE.get(nid); if (!e) continue;
      enemyErr.push(Math.hypot(e[2] - x, e[3] - z));
      enemyState.total++; if (e[4] === st) enemyState.same++; else { const k = `${e[1]}：服务器 ${e[4] || '—'} / 客户端 ${st || '—'}`; enemyState.diff[k] = (enemyState.diff[k] || 0) + 1; }
    }
  }
  samples.push({ t: Date.now() - tStart, pages: ss, srv: srvStats });
  if (DROP.done && !DROP.rejoined) {
    const c = srvStats?.clients?.find(x => x.slot === ss[DROP.i]?.slot) || srvStats?.clients?.[DROP.i];
    if (c?.ai) DROP.srvAi = true;
    const v0 = ss[0]?.views || {}; if (ss[DROP.i] && !(('p' + ss[DROP.i].slot) in v0)) DROP.hidden = true;
  }
  if (DROP.rejoined && ss[DROP.i]?.mode === 'play' && ss[DROP.i]?.role === 'client' && ss[DROP.i]?.snaps > 5) DROP.backPlay = true;
  if (ROOMS.checked && !ROOMS.closed && srvStats?.gateway?.rooms === 1) ROOMS.closed = true;
  const inPlay = (s) => s && s.role === 'client' && s.mode === 'play';
  ss.forEach((s, i) => {
    if (!inPlay(s)) { lastPos[i] = null; return; }
    if (lastPos[i]) travel[i] += Math.hypot(s.pos[0] - lastPos[i][0], s.pos[2] - lastPos[i][2]);
    lastPos[i] = s.pos;
    for (const [k, v] of Object.entries(s.views || {})) {
      const j = ss.findIndex(o => o && 'p' + o.slot === k); if (j < 0 || !inPlay(ss[j])) continue;
      const me = ss[j].pos, key = `机器人${i + 1} 看 机器人${j + 1}`;
      (viewErr[key] ||= []).push(Math.hypot(v[0] - me[0], v[1] - me[1], v[2] - me[2]));
    }
  });
  const s0 = ss[0];
  const C = srvStats?.campaign;
  if (CAMP.length && C) {
    if (C.done) { log('战役测试：全部章节打完'); break; }
    if (samples.length % 15 === 0) log(`  ${Math.floor((Date.now() - tStart) / 60000)}分 · 第 ${C.chapter} 章 步骤 ${C.step}/${C.steps}「${C.text}」· 场上敌人 ${srvStats.enemies} · 读档 ${srvStats.wipes} · 生命 ${ss.map(s => s ? (s.spectating ? '观战' : s.downed ? '倒地' : s.hp) : '—').join(' / ')}`);
  }
  if (!CAMP.length && samples.length % 10 === 0 && s0) log(`  ${Math.round((Date.now() - tStart) / 1000)}s · 延迟 ${ss.map(s => s?.rtt ?? '—').join(' / ')}ms · 校正 ${ss.map(s => s?.corr ?? '—').join(' / ')} 次 · 敌人 服务器 ${s0.srvEnemies} / 本地 ${ss.map(s => s?.localEnemies ?? '—').join(' / ')}`);
  if (opt.pvp && srvStats?.pvp && samples.length % 15 === 0) log(`  PVP 比分：${srvStats.pvp.scores.map(s => `${s.name} ${s.kills}杀${s.deaths}死`).join(' · ')}`);
}

// ---- 5. 报告 ----
const fin = await Promise.all(pages.map(evalStats));
let srvFin = null; try { srvFin = await (await fetch(`http://127.0.0.1:${opt.port}/stats`)).json(); } catch { /* 忽略 */ }
const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const pct = (a, p) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const r2 = (x) => Math.round(x * 100) / 100;
const mins = CAMP.length ? Math.max(1, (Date.now() - tStart) / 60000) : opt.seconds / 60;
const GAP = CAMP.length ? 1500 : 500;   // 战役测试：换章加载地图那几秒不计入；第 4 章分区流式加载时浏览器会卡一下，放宽一点
const checks = [];
const ok = (cond, text) => { checks.push({ ok: !!cond, text }); return cond; };
fin.forEach((s, i) => {
  const n = `机器人${i + 1}`;
  if (!s) { ok(false, `${n}：读不到状态`); return; }
  if (!CAMP.length) ok(s.role === 'client' && s.mode === 'play', `${n} 一直在游戏里（${s.role} / ${s.mode}）`);
  ok(s.snapRate >= 17, `${n} 每秒收到快照 ${s.snapRate} 次（服务器每秒发 20 次，≥ 17 算正常）`);
  ok(s.snapGapMax < GAP, `${n} 两个快照之间最长隔了 ${s.snapGapMax}ms（< ${GAP}ms）· 这个浏览器页面最长卡了 ${s.stallMax}ms、卡顿超过 250ms 共 ${s.stalls} 次`);
  ok(travel[i] > mins * 60 * 0.3, `${n} 走了 ${Math.round(travel[i])} 米（机器人在动）`);
  ok(s.corr / mins < 15, `${n} 每分钟被服务器校正 ${r2(s.corr / mins)} 次（< 15；放机动技能、被击退、坐电梯时会有）`);
  ok(s.mismatchPct < 5, `${n} 敌人数量和服务器对不上的快照占 ${s.mismatchPct}%（< 5%）`);
});
for (const [k, a] of Object.entries(viewErr)) ok(avg(a) < 2.5 + opt.lag / 1000 * 6, `${k}：位置差平均 ${r2(avg(a))} 米、最大 ${r2(Math.max(...a))} 米（显示比本人晚 100ms + 网络延迟，走路时 1 米左右是正常的）`);
// ---- M5c：开枪、技能、伤害 ----
const srvC = (i) => srvFin?.clients?.find(c => c.slot === fin[i]?.slot)?.m5c;
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
const GONE = ['敌人已经没了', '火箭弹已经没了'];
let killsAll = 0, hurtsAll = 0;
fin.forEach((s, i) => {
  const n = `机器人${i + 1}（${opt.heroes[i]}）`, m = srvC(i); if (!s || !m) return;
  killsAll += m.kills; hurtsAll += m.hurts;
  ok(s.bot.shots > 10, `${n} 开了 ${s.bot.shots} 枪`);
  ok(s.hitsSent > 5 || opt.heroes[i] === 'egret', `${n} 报告命中 ${s.hitsSent} 次`);
  const bad = m.hitsIn - m.hitsOk - GONE.reduce((a, k) => a + (m.rej[k] || 0), 0);
  ok(m.hitsIn === 0 || bad / m.hitsIn < 0.1, `${n} 服务器收到命中 ${m.hitsIn} 次，接受 ${m.hitsOk} 次；可疑的拒绝 ${bad} 次（< 10%；「敌人已经没了」不算，几个人同时打一个很常见）`);
  if (CAMP.length) return;   // 战役测试：机器人按自动测试员的规则放技能（不是每种都会放），不检查技能次数
  const mob = sum(m.mob), tac = Object.entries(m.casts).filter(([k]) => !['shieldOff', 'turret', 'dome', 'analyze', 'res'].includes(k)).reduce((a, [, v]) => a + v, 0);
  const ultN = ['turret', 'dome', 'analyze', 'res'].reduce((a, k) => a + (m.casts[k] || 0), 0);
  if (opt.heroes[i] !== 'raven') ok(mob > 0, `${n} 服务器看到机动技能 ${mob} 次（${Object.entries(m.mob).map(([k, v]) => `${k} ${v}`).join('、') || '—'}）`);
  ok(tac > 0, `${n} 战术技能被服务器执行 ${tac} 次`);
  if (opt.testUlt) ok(ultN > 0, `${n} 终极被服务器执行 ${ultN} 次`);
});
ok(killsAll > 0, opt.pvp ? `真人之间一共击杀 ${killsAll} 次（服务器结算）` : `真人一共击毁 ${killsAll} 个敌人（服务器结算）`);
ok(hurtsAll > 0, `真人一共受伤 ${hurtsAll} 次（${opt.pvp ? '伤害由对手造成' : '敌人的伤害'}，由服务器结算，客户端收到受伤事件 ${fin.reduce((a, s) => a + (s?.hurts || 0), 0)} 次）`);
// ---- PVP：比分、死亡归属 ----
if (opt.pvp) {
  const P = srvFin?.pvp;
  ok(!!P, 'PVP：/stats 返回了比分数据');
  if (P) {
    ok(P.scores.length === opt.players, `PVP：比分表记录了 ${P.scores.length} 个座位（应为 ${opt.players}）`);
    const kSum = P.scores.reduce((a, s) => a + s.kills, 0), dSum = P.scores.reduce((a, s) => a + s.deaths, 0);
    ok(dSum > 0, `PVP：一共发生 ${dSum} 次死亡（说明重生 / 死亡流程被触发过）`);
    ok(kSum > 0 && kSum <= dSum, `PVP：其中 ${kSum} 次死亡能归因到某个击杀者（≤ 总死亡次数；摔死等无归属死亡不算击杀）`);
  }
}
// ---- M5d：战役 ----
const CL = srvFin?.campaign?.chapters || [];
if (CAMP.length) {
  for (const n of CAMP) {
    const c = CL.filter(x => x.n === n).pop();
    ok(c && c.result === 'win', `第 ${n} 章${c ? `《${c.title}》` : ''} ${c ? (c.result === 'win' ? '打通' : '没打完（停在「' + (c.steps[c.steps.length - 1]?.text ?? '?') + '」）') : '没开始'}${c ? ` · ${Math.floor(c.secs / 60)}:${String(c.secs % 60).padStart(2, '0')} · 读档 ${c.wipes} · 倒地 ${c.downs} · 协助 ${c.assists}` : ''}`);
  }
  const assists = CL.reduce((a, c) => a + c.assists, 0);
  ok(assists <= CAMP.length, `协助 ${assists} 次（≤ 每章 1 次；协助多说明机器人在某一步卡住了，见下面的每步用时）`);
  fin.forEach((s, i) => { if (s) ok(s.wins >= CL.filter(c => c.result === 'win').length, `机器人${i + 1} 收到章节完成 ${s.wins} 次（每打通一章 1 次）`); });
  if (opt.testDown) {
    const forced = CL.reduce((a, c) => a + (c.forced || 0), 0), rev = CL.reduce((a, c) => a + (c.revived || 0), 0), spec = CL.reduce((a, c) => a + (c.spectated || 0), 0);
    ok(forced > 0, `测试打倒真人 ${forced} 次`);
    ok(forced === 0 || rev / Math.max(1, rev + spec) >= 0.6, `倒地后被扶起 ${rev} 次、超时进观战 ${spec} 次（扶起 ≥ 60%；队友在交战时可能来不及扶）`);
    fin.forEach((s, i) => { const m = srvC(i); if (s && m && m.downs) ok(s.downs >= Math.min(m.downs, 1), `机器人${i + 1} 自己的屏幕上看到倒地 ${s.downs} 次（服务器记 ${m.downs} 次）`); });
  }
}
if (opt.enemies) {
  ok(enemyMaxSeen > 0 && enemyErr.length > 0, `场上出现过敌人（服务器最多同时 ${enemyMaxSeen} 个，比对了 ${enemyErr.length} 次）`);
  if (enemyErr.length) {
    ok(avg(enemyErr) < 1.2 + opt.lag / 1000 * 4, `敌人位置：客户端显示的和服务器的差平均 ${r2(avg(enemyErr))} 米、P95 ${r2(pct(enemyErr, 0.95))} 米（客户端显示 100ms 前的状态，走动的敌人差半米左右是正常的）`);
    ok(enemyState.same / enemyState.total >= 0.85, `敌人 AI 状态（巡逻 / 攻击 / 追击…）和服务器一致的比例 ${Math.round(enemyState.same / enemyState.total * 100)}%（≥ 85%；状态刚切换的那一下会不一致）`);
  }
}
// ---- M5e：掉线接管、多房间、流量 ----
if (opt.testDrop && pages.length > 1) {
  const n = `机器人${DROP.i + 1}（${opt.heroes[DROP.i]}）`, m = srvC(DROP.i);
  if (opt.heroes[DROP.i] !== 'egret') ok(DROP.srvAi, `${n} 掉线后服务器让 AI 接管了他的英雄`);
  ok(DROP.hidden, `${n} 掉线后，别人的屏幕上不再显示他本人（显示接管的 AI 队友）`);
  ok(DROP.backPlay, `${n} 重连后回到了游戏里`);
  ok(m && m.restores >= 1 || opt.heroes[DROP.i] === 'egret', `服务器把英雄交还给 ${n}（交还 ${m?.restores ?? 0} 次）`);
}
if (opt.testRooms) {
  ok(ROOMS.two, `再开一个房间：服务器上同时有 2 个房间，各自是独立的进程（进程号 ${ROOMS.pids.join(' / ') || '—'}）`);
  ok(ROOMS.closed, '没人的那个房间自己关掉了（大厅里没人 10 秒后）');
}
{
  const cs = srvFin?.clients || [], js = cs.reduce((a, c) => a + (c.kbOut || 0), 0), wr = cs.reduce((a, c) => a + (c.wireKbOut || 0), 0);
  if (js > 0 && wr > 0) ok(wr / js < 0.5, `压缩：快照 JSON 一共 ${js} KB，网线上实际发出 ${wr} KB（${Math.round(wr / js * 100)}%，< 50%）· 每人每秒约 ${r2(wr / Math.max(1, cs.length) / (mins * 60))} KB`);
}
if (srvFin) ok(srvFin.tick.p95 < 33, `服务器每步模拟 P95 ${srvFin.tick.p95}ms（< 33ms）`);
if (srvFin?.wake) ok(CAMP.length ? srvFin.wake.skippedSnaps / Math.max(1, mins * 60 * 20) < 0.02 : srvFin.wake.late <= 2, `服务器主循环醒来晚了 100ms 以上 ${srvFin.wake.late} 次、因此跳过快照 ${srvFin.wake.skippedSnaps} 个（最长一次隔了 ${Math.round(srvFin.wake.max)}ms）`);
if (CHAT.sent) {
  const logs = await Promise.all(pages.map(p => p.evaluate(() => window.__net?.chatLog?.() ?? null).catch(() => null)));
  const want = pages.map((_, i) => `测试聊天 ${i + 1}：你好`);
  const miss = logs.map((l, i) => l ? want.filter(w => !l.some(m => !m.sys && m.text === w)).length : -1);
  ok(miss.every(x => x === 0), `聊天：${pages.length} 个机器人各发一条，每个人都收到了全部 ${want.length} 条${miss.some(x => x) ? `（缺：${miss.map((x, i) => `机器人${i + 1} ${x < 0 ? '读不到' : x + ' 条'}`).join('，')}）` : ''}`);
  const sysN = (logs[0] || []).filter(m => m.sys).length;
  ok(!opt.testDrop || sysN > 0, `聊天：系统消息（进入 / 掉线 / 重连）${sysN} 条`);
}
ok(!errors.length, `页面错误 ${errors.length} 条`);
const pass = checks.every(c => c.ok);

const L = [];
L.push('# 联网自动测试报告', '',
  `- 时间：${new Date().toLocaleString()}`,
  `- 设置：${opt.players} 个机器人（${opt.heroes.join(' / ')}）· ${CAMP.length ? `战役第 ${CAMP.join(', ')} 章${opt.testDown ? `（每 ${opt.testDown} 秒打倒一个真人）` : ''}` : opt.pvp ? 'PVP 零点竞技场混战' : `第 ${opt.chapter} 章`} · 难度 ${opt.diff} · 测 ${opt.seconds} 秒 · 测试敌人 ${opt.enemies} 个 · 模拟网络：往返延迟 ${opt.lag}ms、抖动 ${opt.jitter}ms、丢包 ${opt.loss}%`,
  `- 结论：${pass ? '✅ 全部通过' : '❌ 有问题（见下）'}`, '', '## 检查项', '', ...checks.map(c => `- ${c.ok ? '✅' : '❌'} ${c.text}`), '',
  '## 每个客户端', '',
  '| 机器人 | 英雄 | 延迟 平均 / 最大 | 快照 次/秒 · 最长间隔 | 收 / 发 KB/s | 校正 次（每分钟）· 平均 / 最大误差 | 发出指令 | 走了 | 敌人对不上 |',
  '|---|---|---|---|---|---|---|---|---|');
fin.forEach((s, i) => { if (s) L.push(`| ${i + 1} | ${opt.heroes[i]} | ${s.rttAvg} / ${s.rttMax}ms | ${s.snapRate} · ${s.snapGapMax}ms | ${s.kbpsIn} / ${s.kbpsOut} | ${s.corr}（${r2(s.corr / mins)}）· ${s.corrAvg} / ${s.corrMax}m | ${s.seq} | ${Math.round(travel[i])}m · ${s.bot.legs} 段 · 跳 ${s.bot.jumps} 次 | ${s.mismatchPct}% |`); });
L.push('', '「校正」：本地预测的位置和服务器算出来的差了 5 厘米以上，从服务器的位置重放。平地上走应该几乎没有；被击退、站在移动的电梯上、撞到别的玩家时会有。', '',
  '## 看到的其他玩家位置 vs 他本人的位置', '', '| 谁看谁 | 平均 | P95 | 最大 |', '|---|---|---|---|',
  ...Object.entries(viewErr).map(([k, a]) => `| ${k} | ${r2(avg(a))}m | ${r2(pct(a, 0.95))}m | ${r2(Math.max(...a))}m |`), '');
L.push('## 战斗与技能', '',
  (CAMP.length ? '（战役测试：统计是全部章节累计的）' : ''), '', '| 机器人 | 开枪 | 报告命中 → 服务器接受 | 拒绝原因 | 击毁 | 造成伤害 | 治疗 | 受伤 次 / 点 | 倒地 | 机动 | 战术 / 终极（服务器执行） | 被拒的施放 |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|');
fin.forEach((s, i) => {
  const m = srvC(i); if (!s || !m) return;
  const casts = Object.entries(m.casts).map(([k, v]) => `${k} ${v}`).join('、') || '—';
  L.push(`| ${i + 1} ${opt.heroes[i]} | ${s.bot.shots} | ${s.hitsSent} → ${m.hitsOk}/${m.hitsIn} | ${Object.entries(m.rej).map(([k, v]) => `${k} ${v}`).join('、') || '—'} | ${m.kills} | ${m.dmg} | ${m.healed} | ${m.hurts} / ${m.hurtDmg} | ${m.downs} | ${Object.entries(m.mob).map(([k, v]) => `${k} ${v}`).join('、') || '—'} | ${casts} | ${Object.entries(m.castRej).map(([k, v]) => `${k} ${v}`).join('、') || '—'} |`);
});
L.push('', `- 服务器：一共击毁 ${srvFin?.kills ?? '—'} 个（包括 AI 队友和炮台的）· 全灭读档 ${srvFin?.wipes ?? 0} 次 · ${opt.testUlt ? '测试模式：每 20 秒给所有人充满终极' : '终极按正常规则充能'}`,
  '- 「报告命中」是客户端说打中了几次；服务器检查射速、射线起点、有没有穿墙、命中点在不在敌人身上，通过了才按服务器的数值扣血。', '');
if (opt.pvp && srvFin?.pvp) {
  const P = srvFin.pvp, scores = [...P.scores].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  L.push('## PVP 比分', '', `- 比赛是否仍在进行：${P.active ? '是（测试提前结束了，没打到封顶条件；可以加长 --seconds，或 --players 调少让更快出结果）' : '否（已经打完一局）'}`, '',
    '| 名次 | 座位 | 名字 | 击杀 | 死亡 |', '|---|---|---|---|---|');
  scores.forEach((s, i) => L.push(`| ${i + 1} | ${s.slot} | ${s.name} | ${s.kills} | ${s.deaths} |`));
  L.push('');
}
if (CL.length) {
  L.push('## 战役', '', '| 章 | 结果 | 真实用时 | 读档 | 倒地（真人，其中测试打倒） | 被扶起 / 进观战 | 协助 | 击毁 |', '|---|---|---|---|---|---|---|---|');
  for (const c of CL) L.push(`| ${c.n} ${c.title} | ${c.result === 'win' ? '✅ 通过' : '… 没打完'} | ${Math.floor(c.secs / 60)}:${String(c.secs % 60).padStart(2, '0')} | ${c.wipes} | ${c.downs}（${c.forced || 0}） | ${c.revived || 0} / ${c.spectated || 0} | ${c.assists} | ${c.kills} |`);
  for (const c of CL) {
    L.push('', `### 第 ${c.n} 章 ${c.title}`, '', '| 步 | 目标 | 类型 | 用时 | 协助 |', '|---|---|---|---|---|');
    for (const s of c.steps) L.push(`| ${s.n} | ${s.text} | ${s.type} | ${Math.floor(s.secs / 60)}:${String(s.secs % 60).padStart(2, '0')} | ${s.assists.join('；')} |`);
  }
  L.push('', `- 每个机器人：${fin.map((s, i) => s ? `机器人${i + 1} 跳过台词 / 过场请求 ${s.skips} 次、经历读档 ${s.retries} 次、自己倒地 ${s.downs} 次` : '').filter(Boolean).join('；')}`,
    '- 真实用时包括台词和过场（机器人一开始就请求跳过，房主的跳过对所有人生效）。', '');
}
if (enemyErr.length) {
  L.push('## 敌人同步', '', `- 比对 ${enemyErr.length} 次：位置差 平均 ${r2(avg(enemyErr))}m · P95 ${r2(pct(enemyErr, 0.95))}m · 最大 ${r2(Math.max(...enemyErr))}m`,
    `- AI 状态一致 ${enemyState.same}/${enemyState.total}（${Math.round(enemyState.same / enemyState.total * 100)}%）`, '');
  const d = Object.entries(enemyState.diff).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (d.length) L.push('| 不一致的情况 | 次数 |', '|---|---|', ...d.map(([k, n]) => `| ${k} | ${n} |`), '');
}
if (srvFin) {
  L.push('## 服务器', '', `- 每步模拟（30Hz，预算 33ms）：P50 ${srvFin.tick.p50}ms · P95 ${srvFin.tick.p95}ms · 最长 ${srvFin.tick.max}ms · 内存 ${srvFin.rssMB}MB · 场上敌人 ${srvFin.enemies}`,
    srvFin.wake ? `- 主循环两次醒来的间隔：P50 ${srvFin.wake.p50}ms · P95 ${srvFin.wake.p95}ms · 最长 ${Math.round(srvFin.wake.max)}ms · 晚了 100ms 以上 ${srvFin.wake.late} 次 · 跳过快照 ${srvFin.wake.skippedSnaps} 个（同一台电脑上跑着浏览器时，CPU 被抢走会让它醒得晚）` : '', '',
    '| 座位 | 发出快照 | 相邻两个最长间隔 | 发送缓冲最多积压 |', '|---|---|---|---|',
    ...srvFin.clients.map(c => `| ${c.slot} | ${c.snaps ?? '—'} | ${c.snapGapMax ?? '—'}ms | ${c.bufMaxKB ?? '—'} KB |`), '',
    '「重复」是客户端每批多带的最近 2 条指令（防丢包），服务器认出来丢掉，数量多是正常的；「缺失」才是真丢了的。', '', '| 座位 | 名字 | 收到指令 | 重复（补发的）| 缺失 | 人为丢弃 | 快照 JSON 发出 KB | 网线上实际发出 KB（压缩后） | 收到 KB | 掉线接管 / 交还 |', '|---|---|---|---|---|---|---|---|---|---|',
    ...srvFin.clients.map(c => `| ${c.slot} | ${c.name} | ${c.framesIn} | ${c.dupes} | ${c.gaps} | ${c.dropped} | ${c.kbOut} | ${c.wireKbOut ?? '—'} | ${c.kbIn} | ${c.m5c?.takeovers ?? 0} / ${c.m5c?.restores ?? 0} |`), '');
}
if (errors.length) L.push('## 页面错误', '', ...errors.slice(0, 30).map(e => '- `' + e.slice(0, 400).replace(/`/g, "'") + '`'), '');
L.push('## 服务器日志（最后 30 行）', '', '```', ...srvLog.slice(-30), '```');
const md = L.join('\n');
const dir = join(ROOT, 'tools', 'reports'); mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
writeFileSync(join(dir, `nettest-${stamp}.md`), md, 'utf8');
writeFileSync(join(dir, `nettest-${stamp}.json`), JSON.stringify({ opt, pass, checks, final: fin, server: srvFin, enemySync: enemyErr.length ? { n: enemyErr.length, avg: r2(avg(enemyErr)), p95: r2(pct(enemyErr, 0.95)), max: r2(Math.max(...enemyErr)), stateSame: enemyState.same, stateTotal: enemyState.total, diff: enemyState.diff } : null, viewErr: Object.fromEntries(Object.entries(viewErr).map(([k, a]) => [k, { avg: r2(avg(a)), p95: r2(pct(a, 0.95)), max: r2(Math.max(...a)) }])), travel, errors, samples: samples.filter((_, i) => i % 5 === 0) }, null, 2), 'utf8');
console.log('\n' + md.split('\n').slice(0, 8 + checks.length).join('\n'));
log(`报告：tools/reports/nettest-${stamp}.md`);
await cleanup();
process.exit(pass ? 0 : 1);
