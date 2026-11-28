// 命令行自动测试：启动 Vite 开发服务器 → 用无头 Edge / Chrome 打开游戏 → 跑自动测试员 → 把报告写到 tools/reports/
//
//   npm run autotest                                   跑第 1–5 章（默认 ×8 加速、类人模式、普通难度、不渲染）
//   npm run autotest -- --chapters 4                   只跑第 4 章
//   npm run autotest -- --chapters 3,4 --diff hard --mode ideal --speed 12
//   npm run autotest -- --chapters 1 --hero anvil         用铁砧打（spark / anvil / raven / egret，默认 spark）
//   npm run autotest -- --chapters 1 --mirror             打开镜像分身（2 人：敌人缩放、倒地 / 扶起 / 观战规则）
//   npm run autotest -- --headed --render              打开浏览器窗口、正常渲染，可以在旁边看（建议配合 --speed 2）
//   npm run autotest -- --browser chrome               用 Chrome（默认：Windows 用 Edge，其他系统用 Chrome）
//
// 依赖 playwright-core（只是控制浏览器的库，不会下载浏览器），用电脑上已经装好的 Edge / Chrome。
// 退出码：全部通过 0，有章节没通过或有运行错误 1，测试本身没能跑起来 2。
import { createServer } from 'vite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k) => argv.includes('--' + k);
const opt = {
  chapters: arg('chapters', '1,2,3,4,5'), speed: arg('speed', '8'), mode: arg('mode', 'human'), diff: arg('diff', 'normal'), hero: arg('hero', 'spark'), mirror: flag('mirror'),
  headed: flag('headed'), render: flag('render') || flag('headed'), browser: arg('browser', process.platform === 'win32' ? 'msedge' : 'chrome'),
  port: Number(arg('port', '5199')), maxMinutes: Number(arg('timeout', '180')),   // 整个测试的真实时间上限（分钟）
};

let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { console.error('找不到 playwright-core。先运行：npm install（package.json 的 devDependencies 里已经加了它）'); process.exit(2); }

const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
log('启动开发服务器…');
const server = await createServer({ root: ROOT, logLevel: 'warn', server: { host: '127.0.0.1', port: opt.port, strictPort: false } });
await server.listen();
const base = server.resolvedUrls?.local?.[0] || `http://127.0.0.1:${opt.port}/`;
const q = new URLSearchParams({ autotest: opt.chapters, speed: opt.speed, mode: opt.mode, diff: opt.diff, hero: opt.hero });
if (opt.mirror) q.set('mirror', '1');
if (!opt.render) q.set('render', '0');
const url = `${base}?${q}`;

const launchArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
let browser = null;
for (const ch of [opt.browser, opt.browser === 'msedge' ? 'chrome' : 'msedge']) {
  try { browser = await chromium.launch({ channel: ch, headless: !opt.headed, args: launchArgs }); log(`浏览器：${ch}${opt.headed ? '（有窗口）' : '（无头）'}`); break; }
  catch (e) { log(`启动 ${ch} 失败：${String(e.message || e).split('\n')[0]}`); }
}
if (!browser) { console.error('Edge 和 Chrome 都启动不了。请确认至少装了其中一个，或者用 --browser 指定。'); await server.close(); process.exit(2); }

const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors = [];
page.on('pageerror', (e) => { errors.push(String(e.message || e)); log('页面错误：', String(e.message || e).split('\n')[0]); });
page.on('console', (m) => { const t = m.text(); if (t.startsWith('[autotest]') || t.startsWith('[stream]') || m.type() === 'error') log(t.split('\n')[0]); });
log('打开', url);
await page.goto(url, { waitUntil: 'load' });

// 每 15 秒打印一次进度；全部跑完、或者超过真实时间上限就结束
const t0 = Date.now();
let report = null;
for (;;) {
  await new Promise(r => setTimeout(r, 15000));
  let st;
  try { st = await page.evaluate(() => { const a = window.__autotest; return a ? { done: a.done, s: a.status() } : null; }); }
  catch (e) { log('读取进度失败：', String(e.message || e).split('\n')[0]); break; }
  if (!st) { log('页面里还没有自动测试员（加载中？）'); }
  else if (st.done) { report = await page.evaluate(() => window.__autotest.report); break; }
  else { const s = st.s; log(`第 ${s.chapter} 章 · 步骤 ${s.step}/${s.steps}「${s.text || '…'}」· 游戏时间 ${Math.floor(s.gameSec / 60)}:${String(s.gameSec % 60).padStart(2, '0')} · 读档 ${s.retries} · 倒地 ${s.downs} · 卡住 ${s.stuck} · 协助 ${s.assists}`); }
  if (Date.now() - t0 > opt.maxMinutes * 60000) {
    log(`超过 ${opt.maxMinutes} 分钟，停止。`);
    await page.evaluate(() => window.__autotest?.stop()).catch(() => {});
    await new Promise(r => setTimeout(r, 4000));   // 等测试员收尾（还原环境、生成报告）
    report = await page.evaluate(() => window.__autotest?.report).catch(() => null);
    break;
  }
}

const dir = join(ROOT, 'tools', 'reports'); mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
let code = 2;
if (report) {
  if (errors.length) report.errors = [...(report.errors || []), ...errors.map(e => '页面错误：' + e)];
  const md = report.markdown + (errors.length ? '\n\n## 页面错误（浏览器报告）\n' + errors.map(e => '- `' + e.slice(0, 300) + '`').join('\n') : '');
  writeFileSync(join(dir, `autotest-${stamp}.md`), md, 'utf8');
  writeFileSync(join(dir, `autotest-${stamp}.json`), JSON.stringify(report, null, 2), 'utf8');
  log(`报告：tools/reports/autotest-${stamp}.md`);
  console.log('\n' + md.split('\n').slice(0, 14).join('\n'));
  code = report.ok && !errors.length ? 0 : 1;
} else {
  try { await page.screenshot({ path: join(dir, `autotest-${stamp}-fail.png`) }); log(`没拿到报告，截图在 tools/reports/autotest-${stamp}-fail.png`); } catch { /* 忽略 */ }
  if (errors.length) writeFileSync(join(dir, `autotest-${stamp}-errors.txt`), errors.join('\n\n'), 'utf8');
}
await browser.close(); await server.close();
process.exit(code);
