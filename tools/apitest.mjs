// 账号 + 后台接口 + 聊天的自动测试（v9.9 / v9.10）：npm run apitest
//   在一个临时数据目录里启动联网服务器（网关），用 HTTP 和 WebSocket 把玩家账号、后台管理的每个功能都走一遍，
//   最后重启一次服务器，检查账号和设置有没有存下来。不需要浏览器，大约 30 秒。
// 报告：tools/reports/apitest-时间.md。退出码：全部通过 0，有失败 1，测试本身没能跑起来 2
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8097, BASE = `http://127.0.0.1:${PORT}`, WS = `ws://127.0.0.1:${PORT}/ws`, ADMIN_PASS = 'test-admin-123';
const NET_VERSION = Number((readFileSync(join(ROOT, 'src', 'net', 'proto.ts'), 'utf8').match(/NET_VERSION = (\d+)/) || [])[1] || 0);
const DATA = mkdtempSync(join(tmpdir(), 'pulse-apitest-'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
if (!existsSync(join(ROOT, 'server', 'dist', 'boot.js'))) { console.error('没有服务器构建：npm run apitest 会先自动构建'); process.exit(2); }

// ---------- 启动 / 停止服务器 ----------
let srv = null, srvLog = [];
async function startServer() {
  srvLog = [];
  srv = spawn(process.execPath, ['server/dist/boot.js', '--serve', '--port', String(PORT), '--data', DATA, '--admin-pass', ADMIN_PASS, '--max-rooms', '2'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let ready = false;
  const on = (b) => { for (const l of String(b).split(/\r?\n/)) if (l.trim()) { srvLog.push(l); if (l.includes('联网服务器已启动')) ready = true; } };
  srv.stdout.on('data', on); srv.stderr.on('data', on);
  for (let i = 0; i < 200 && !ready; i++) await sleep(100);
  if (!ready) throw new Error('服务器没能启动：\n' + srvLog.slice(-15).join('\n'));
  await sleep(1500);   // 等备用房间进程起来
}
async function stopServer() { if (!srv) return; await sleep(1500); srv.kill(); await new Promise(r => { srv.once('exit', r); setTimeout(r, 3000); }); srv = null; }   // 先等 1.5 秒：账号文件是合并写盘的

// ---------- HTTP ----------
let adminCookie = '';
async function http(path, { method, body, token, admin, noHeader } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  if (admin) { headers.cookie = adminCookie; if (!noHeader) headers['x-admin'] = '1'; }
  const r = await fetch(BASE + path, { method: method || (body !== undefined ? 'POST' : 'GET'), headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('ps_admin=')) adminCookie = sc.split(';')[0];
  let d = null; const txt = await r.text(); try { d = JSON.parse(txt); } catch { d = txt; }
  return { status: r.status, d };
}
// ---------- WebSocket 客户端 ----------
function wsClient(query, hello) {
  const msgs = [], c = { msgs, closed: false, ws: new WebSocket(`${WS}?${query}`) };
  c.ws.on('open', () => c.ws.send(JSON.stringify({ t: 'hello', v: NET_VERSION, ...hello })));
  c.ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch { /* 忽略 */ } });
  c.ws.on('close', () => { c.closed = true; });
  c.ws.on('error', () => { /* 之后会 close */ });
  c.wait = async (pred, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) return m; await sleep(50); } return null; };
  c.waitClosed = async (ms = 5000) => { const t0 = Date.now(); while (!c.closed && Date.now() - t0 < ms) await sleep(50); return c.closed; };
  c.close = () => { try { c.ws.close(); } catch { /* 忽略 */ } };
  return c;
}

// ---------- 检查项 ----------
const checks = [];
const ok = (cond, text, detail = '') => { checks.push({ ok: !!cond, text, detail }); log(cond ? '✅' : '❌', text, cond ? '' : detail); return !!cond; };
const errOf = (r) => typeof r.d === 'object' ? r.d?.error || '' : String(r.d).slice(0, 80);

async function run() {
  log(`启动服务器（临时数据目录 ${DATA}）…`);
  await startServer();

  // ===== 玩家账号 =====
  let r = await http('/api/info');
  ok(r.status === 200 && r.d.allowRegister === true && r.d.allowGuestsOnline === true, '公开信息 /api/info：默认开放注册、允许游客联机');
  r = await http('/api/register', { body: { name: '测试员A', pass: 'secret1' } });
  ok(r.status === 200 && r.d.token && r.d.me?.name === '测试员A', '注册账号「测试员A」，拿到登录令牌', errOf(r));
  let tokA = r.d.token; const idA = r.d.me?.id;
  r = await http('/api/register', { body: { name: '测试员a', pass: 'secret1' } });
  ok(r.status === 400 && /已经被注册/.test(errOf(r)), '同名注册（大小写不同也算同名）被拒绝', errOf(r));
  r = await http('/api/register', { body: { name: 'x', pass: 'secret1' } });
  ok(r.status === 400, '名字太短被拒绝', errOf(r));
  r = await http('/api/register', { body: { name: '游客007', pass: 'secret1' } });
  ok(r.status === 400, '名字里带「游客」被拒绝', errOf(r));
  r = await http('/api/register', { body: { name: '测试员B', pass: '123' } });
  ok(r.status === 400, '密码太短被拒绝', errOf(r));
  r = await http('/api/register', { body: { name: '测试员B', pass: 'secret2' } });
  ok(r.status === 200, '注册第二个账号「测试员B」', errOf(r));
  r = await http('/api/login', { body: { name: '测试员A', pass: 'wrong!' } });
  ok(r.status === 401, '密码错误不能登录', errOf(r));
  r = await http('/api/login', { body: { name: '测试员A', pass: 'secret1' } });
  ok(r.status === 200 && r.d.token, '正确密码登录', errOf(r));
  r = await http('/api/me', { token: tokA });
  ok(r.status === 200 && r.d.me?.name === '测试员A' && !('hash' in (r.d.me || {})), '/api/me 返回自己的资料（不含密码哈希）', errOf(r));
  r = await http('/api/me', { token: 'not-a-token' });
  ok(r.status === 401, '假令牌被拒绝', errOf(r));
  r = await http('/api/progress', { method: 'PUT', token: tokA, body: { unlocked: 3, difficulty: 'hard' } });
  r = await http('/api/progress', { method: 'PUT', token: tokA, body: { unlocked: 2, difficulty: 'hard' } });
  r = await http('/api/progress', { token: tokA });
  ok(r.status === 200 && r.d.progress?.unlocked === 3 && r.d.progress?.difficulty === 'hard', '进度同步：上传解锁到第 3 章后再传第 2 章，服务器保留第 3 章', JSON.stringify(r.d));
  r = await http('/api/result', { token: tokA, body: { chapter: 0, secs: 300, kills: 20, difficulty: 'normal' } });
  ok(r.status === 200 && r.d.me?.stats?.kills === 20 && r.d.me.stats.cleared.includes(0) && r.d.me.stats.playSecs === 300, '单机打通第 1 章：战绩记上（击毁 20、时长 300 秒）', JSON.stringify(r.d?.me?.stats));

  // ===== 后台登录 =====
  r = await http('/admin');
  ok(r.status === 200 && String(r.d).includes('后台'), '后台页面 /admin 能打开');
  r = await http('/admin/api/overview', { admin: true });
  ok(r.status === 401, '没登录后台时接口返回 401');
  r = await http('/admin/api/login', { body: { pass: 'nope' } });
  ok(r.status === 401, '后台密码错误不能登录', errOf(r));
  r = await http('/admin/api/login', { body: { pass: ADMIN_PASS } });
  ok(r.status === 200 && adminCookie, '后台用管理员密码登录（拿到 HttpOnly cookie）', errOf(r));
  r = await http('/admin/api/settings', { method: 'PUT', admin: true, noHeader: true, body: { notice: 'x' } });
  ok(r.status === 403, '写操作缺少 X-Admin 请求头被拒绝（防跨站请求）', errOf(r));
  r = await http('/admin/api/overview', { admin: true });
  ok(r.status === 200 && r.d.cpu && r.d.mem?.totalMB > 0 && r.d.accounts?.total === 2 && r.d.rooms?.max === 2, '概览：CPU、内存、房间上限、账号数（2 个）', JSON.stringify(r.d?.accounts));
  r = await http('/admin/api/accounts?q=测试员', { admin: true });
  ok(r.status === 200 && r.d.total === 2, '账号列表：搜索「测试员」找到 2 个', JSON.stringify(r.d?.total));
  r = await http(`/admin/api/accounts/${idA}`, { admin: true });
  ok(r.status === 200 && r.d.account?.stats?.kills === 20 && r.d.account.progress?.unlocked === 3, '账号详情：战绩和进度', errOf(r));

  // ===== 联机：游客 + 账号 =====
  const guest = wsClient('create=1', { name: '路人甲', create: true, unlocked: 5 });
  const wg = await guest.wait(m => m.t === 'welcome', 20000);
  ok(wg && wg.lobby?.players?.[0]?.guest === true && wg.lobby.players[0].name === '路人甲', '游客创建房间：大厅里标为游客', JSON.stringify(wg?.lobby?.players));
  const code = wg?.lobby?.room;
  const user = wsClient(`room=${code}&auth=${encodeURIComponent(tokA)}`, { name: '冒充的名字', room: code });
  const wu = await user.wait(m => m.t === 'welcome');
  const pu = wu?.lobby?.players?.find(p => p.slot === wu.slot);
  ok(pu && pu.name === '测试员A' && pu.guest === false, '登录的玩家加入：名字固定用账号名（自己填的昵称不算），不标游客', JSON.stringify(pu));
  await sleep(6500);   // 等后台采样一次
  r = await http('/admin/api/rooms', { admin: true });
  const room = r.d?.rooms?.find(x => x.code === code);
  ok(room && room.players.length === 2 && room.players.some(p => p.acctId === idA) && room.brief, '后台房间列表：2 个玩家、能对上账号、有运行简报', JSON.stringify(room?.players?.map(p => p.name)));
  r = await http('/rooms');
  ok(r.status === 200 && !JSON.stringify(r.d).includes('"ip"') && !JSON.stringify(r.d).includes('acctId'), '公开的 /rooms 不暴露玩家 IP 和账号 ID');
  r = await http('/admin/api/overview', { admin: true });
  ok(r.d?.players?.online === 2 && r.d.players.guests === 1 && r.d.players.accounts === 1, '概览：在线 2 人（游客 1、账号 1）', JSON.stringify(r.d?.players));
  r = await http(`/admin/api/rooms/${code}/announce`, { admin: true, body: { text: '服务器 10 分钟后重启' } });
  const n1 = await guest.wait(m => m.t === 'notice'), n2 = await user.wait(m => m.t === 'notice');
  ok(n1?.text === '服务器 10 分钟后重启' && n2, '向房间发公告：房间里两个人都收到', JSON.stringify(n1));
  // ===== 聊天（v9.10） =====
  const isChat = (txt) => (m) => m.t === 'chat' && !m.m.sys && m.m.text === txt;
  user.ws.send(JSON.stringify({ t: 'chat', text: '大家好' }));
  let cm = await guest.wait(isChat('大家好'), 5000);
  ok(cm && cm.m.name === '测试员A' && cm.m.guest === false && cm.m.slot === wu.slot, '聊天：账号玩家发言，房间里的游客收到（名字是账号名、标为账号）', JSON.stringify(cm?.m));
  guest.ws.send(JSON.stringify({ t: 'chat', text: '你好呀' }));
  cm = await user.wait(isChat('你好呀'), 5000);
  ok(cm && cm.m.guest === true && cm.m.name === '路人甲', '聊天：游客发言，标为游客', JSON.stringify(cm?.m));
  guest.ws.send(JSON.stringify({ t: 'chat', text: '  a\u200b\u0007b\n\n c  ' }));
  cm = await user.wait(m => m.t === 'chat' && !m.m.sys && m.m.text.startsWith('a'), 5000);
  ok(cm && cm.m.text === 'ab c', '聊天：去掉控制字符和零宽字符、合并空白', JSON.stringify(cm?.m?.text));
  guest.ws.send(JSON.stringify({ t: 'chat', text: '长'.repeat(300) }));
  cm = await user.wait(m => m.t === 'chat' && !m.m.sys && m.m.text.startsWith('长长'), 5000);
  ok(cm && [...cm.m.text].length === 100, '聊天：超过 100 字截断', String(cm && [...cm.m.text].length));
  await sleep(6500);   // 让发言配额恢复
  for (let i = 0; i < 8; i++) guest.ws.send(JSON.stringify({ t: 'chat', text: '刷屏' + i }));
  const fast = await guest.wait(m => m.t === 'chat' && m.m.sys && /太快/.test(m.m.text), 5000);
  await sleep(500);
  const got = user.msgs.filter(m => m.t === 'chat' && !m.m.sys && /^刷屏\d$/.test(m.m.text)).length;
  ok(fast && got >= 5 && got < 8, `聊天：连发 8 条，前 ${got} 条发出去了，之后提示「发言太快」`, `收到 ${got} 条`);
  r = await http('/admin/api/settings', { method: 'PUT', admin: true, body: { chatFilter: '外挂，广告' } });
  await sleep(400);
  user.ws.send(JSON.stringify({ t: 'chat', text: '有人开外挂' }));
  cm = await guest.wait(m => m.t === 'chat' && !m.m.sys && m.m.text.startsWith('有人开'), 5000);
  ok(cm && cm.m.text === '有人开**', '聊天：后台设置屏蔽词后，「外挂」被换成 **', JSON.stringify(cm?.m?.text));
  const late = wsClient(`room=${code}&auth=${encodeURIComponent((await http('/api/login', { body: { name: '测试员B', pass: 'secret2' } })).d.token)}`, { name: 'B', room: code });
  const hist = await late.wait(m => m.t === 'chatHist', 5000);
  ok(hist && hist.l.some(m => m.text === '大家好') && hist.l.some(m => m.text === '你好呀'), '聊天：后进房间的人收到之前的聊天记录', String(hist?.l?.length));
  const joinSys = await user.wait(m => m.t === 'chat' && m.m.sys && /测试员B/.test(m.m.text) && /进入/.test(m.m.text), 5000);
  ok(joinSys, '聊天：有人进房间时显示系统消息', '');
  late.close(); await sleep(500);
  r = await http(`/admin/api/rooms/${code}/mute`, { admin: true, body: { slot: wu.slot, minutes: 10, reason: '测试禁言' } });
  const mm = await user.wait(m => m.t === 'chat' && m.m.sys && /禁言/.test(m.m.text), 5000);
  user.ws.send(JSON.stringify({ t: 'chat', text: '我被禁言了吗' }));
  const mm2 = await user.wait(m => m.t === 'chat' && m.m.sys && /你被禁言了/.test(m.m.text), 5000);
  await sleep(400);
  ok(r.status === 200 && mm && mm2 && !guest.msgs.some(isChat('我被禁言了吗')), '后台禁言：被禁言的人收到通知，再发言被拦下，别人收不到', errOf(r));
  r = await http(`/admin/api/accounts/${idA}`, { admin: true });
  ok(r.d?.account?.mute?.reason === '测试禁言', '禁言记在账号上（换房间也有效）', JSON.stringify(r.d?.account?.mute));
  r = await http(`/admin/api/accounts/${idA}/mute`, { admin: true, body: { minutes: 0 } });
  await sleep(300);
  user.ws.send(JSON.stringify({ t: 'chat', text: '解除了' }));
  cm = await guest.wait(isChat('解除了'), 5000);
  ok(r.status === 200 && cm, '解除禁言后又能发言', errOf(r));
  await http('/admin/api/settings', { method: 'PUT', admin: true, body: { chatOn: false } }); await sleep(400);
  user.ws.send(JSON.stringify({ t: 'chat', text: '关了还能说吗' }));
  const off = await user.wait(m => m.t === 'chat' && m.m.sys && /关闭了聊天/.test(m.m.text), 5000);
  ok(off && !guest.msgs.some(isChat('关了还能说吗')), '后台关闭聊天后不能发言', '');
  await http('/admin/api/settings', { method: 'PUT', admin: true, body: { chatOn: true, chatFilter: '' } });
  r = await http(`/admin/api/chat?room=${code}`, { admin: true });
  ok(r.status === 200 && r.d.messages.some(m => m.text === '大家好' && m.name === '测试员A') && r.d.messages.some(m => m.text === '有人开**'), '后台聊天记录：能按房间查到（记录的是过滤后的内容）', String(r.d?.total));
  r = await http('/admin/api/chat?q=你好', { admin: true });
  ok(r.status === 200 && r.d.messages.length >= 1 && r.d.messages.every(m => m.text.includes('你好') || m.name.includes('你好')), '后台聊天记录：按内容搜索', String(r.d?.total));
  r = await http('/admin/api/rooms', { admin: true });
  ok(r.d?.rooms?.find(x => x.code === code)?.chat?.some(m => m.text === '解除了'), '后台房间卡片带最近的聊天', '');

  r = await http(`/admin/api/rooms/${code}/kick`, { admin: true, body: { slot: wg.slot, reason: '测试踢人' } });
  const ke = await guest.wait(m => m.t === 'err' && m.fatal);
  ok(ke?.msg === '测试踢人' && await guest.waitClosed(), '踢出游客：他收到原因并被断开', JSON.stringify(ke));
  const lb = await user.wait(m => m.t === 'lobby' && m.lobby.players.length === 1, 5000);
  ok(lb && lb.lobby.players[0].host === true, '被踢的人让出座位，房主转给剩下的人', JSON.stringify(lb?.lobby?.players));

  // ===== 设置：游客联机、维护模式 =====
  r = await http('/admin/api/settings', { method: 'PUT', admin: true, body: { allowGuestsOnline: false, notice: '欢迎来玩' } });
  ok(r.status === 200 && r.d.settings?.allowGuestsOnline === false, '设置：关掉游客联机、写首页公告', errOf(r));
  r = await http('/api/info');
  ok(r.d?.notice === '欢迎来玩' && r.d.allowGuestsOnline === false, '游戏首页读到公告和「要求登录」', JSON.stringify(r.d));
  const g2 = wsClient(`room=${code}`, { name: '路人乙', room: code });
  const e2 = await g2.wait(m => m.t === 'err');
  ok(e2 && /要求登录/.test(e2.msg), '关掉游客联机后，游客连不进房间', JSON.stringify(e2));
  g2.close();
  await http('/admin/api/settings', { method: 'PUT', admin: true, body: { allowGuestsOnline: true, maintenance: true } });
  const g3 = wsClient('create=1', { name: '路人丙', create: true });
  const e3 = await g3.wait(m => m.t === 'err');
  ok(e3 && /维护/.test(e3.msg), '维护模式下不能创建新房间', JSON.stringify(e3));
  g3.close();
  await http('/admin/api/settings', { method: 'PUT', admin: true, body: { maintenance: false } });

  // ===== 封禁 / 解封 =====
  r = await http(`/admin/api/accounts/${idA}/ban`, { admin: true, body: { hours: 24, reason: '测试封禁' } });
  ok(r.status === 200 && r.d.account?.banned?.reason === '测试封禁', '封禁「测试员A」1 天', errOf(r));
  const be = await user.wait(m => m.t === 'err' && m.fatal);
  ok(be && /封禁/.test(be.msg) && await user.waitClosed(), '封禁后他马上被踢出房间（收到封禁原因）', JSON.stringify(be));
  r = await http('/api/me', { token: tokA });
  ok(r.status === 401, '封禁后他原来的登录全部失效', errOf(r));
  r = await http('/api/login', { body: { name: '测试员A', pass: 'secret1' } });
  ok(r.status === 403 && /封禁/.test(errOf(r)), '封禁期间不能登录（提示封禁原因和到期时间）', errOf(r));
  r = await http(`/admin/api/accounts/${idA}/unban`, { admin: true, body: {} });
  r = await http('/api/login', { body: { name: '测试员A', pass: 'secret1' } });
  ok(r.status === 200, '解封后可以登录', errOf(r));
  tokA = r.d?.token;

  // ===== 重置密码 / 删除 =====
  r = await http(`/admin/api/accounts/${idA}/reset-password`, { admin: true, body: {} });
  const np = r.d?.password;
  ok(r.status === 200 && np && np.length >= 6, '重置密码：生成新密码', errOf(r));
  r = await http('/api/login', { body: { name: '测试员A', pass: 'secret1' } });
  ok(r.status === 401, '重置后旧密码不能用', errOf(r));
  r = await http('/api/login', { body: { name: '测试员A', pass: np } });
  ok(r.status === 200, '新密码可以登录', errOf(r));

  // ===== 历史曲线、操作记录 =====
  r = await http('/admin/api/history?range=1h', { admin: true });
  ok(r.status === 200 && r.d.samples?.length >= 2 && 'cpu' in r.d.samples[0], `负载曲线：已有 ${r.d?.samples?.length ?? 0} 个采样点`, errOf(r));
  r = await http('/admin/api/events', { admin: true });
  const types = new Set((r.d?.events || []).map(e => e.type));
  ok(['register', 'login', 'loginFail', 'ban', 'unban', 'kick', 'announce', 'settings', 'resetPass', 'roomCreate', 'mute', 'unmute'].every(t => types.has(t)), '操作记录：注册、登录、失败、封禁、解封、踢人、公告、设置、重置密码、创建房间、禁言、解除禁言都记下了', [...types].join(','));

  // ===== 重启后数据还在 =====
  const idB = (await http('/admin/api/accounts?q=测试员B', { admin: true })).d?.accounts?.[0]?.id;
  r = await fetch(`${BASE}/admin/api/accounts/${idB}`, { method: 'DELETE', headers: { cookie: adminCookie, 'x-admin': '1' } });
  ok(r.status === 200, '删除账号「测试员B」');
  r = await http('/api/login', { body: { name: '测试员B', pass: 'secret2' } });
  ok(r.status === 401, '删除后不能登录');
  log('重启服务器，检查数据有没有存下来…');
  await stopServer(); await startServer();
  r = await http('/api/login', { body: { name: '测试员A', pass: np } });
  ok(r.status === 200 && r.d.me?.stats?.kills === 20 && r.d.me.progress?.unlocked === 3, '重启后：账号、新密码、战绩、进度都还在', JSON.stringify(r.d?.me?.stats));
  r = await http('/api/info');
  ok(r.d?.notice === '欢迎来玩', '重启后：首页公告（设置）还在', JSON.stringify(r.d));
  r = await http('/api/me', { token: tokA });
  ok(r.status === 401, '重启后：重置密码前的旧登录仍然无效');
  r = await http('/admin/api/login', { body: { pass: ADMIN_PASS } });
  ok(r.status === 200, '重启后：后台还能用同一个密码登录');
  r = await http('/admin/api/chat?q=大家好', { admin: true });
  ok(r.d?.messages?.some(m => m.text === '大家好'), '重启后：聊天记录还在（data/chat.log）', String(r.d?.total));
}

let fatal = '';
try { await run(); } catch (e) { fatal = String(e?.stack || e); log('测试出错：', fatal); }
await stopServer().catch(() => {});
try { rmSync(DATA, { recursive: true, force: true }); } catch { /* 忽略 */ }
const pass = !fatal && checks.length > 0 && checks.every(c => c.ok);
const L = ['# 账号、后台与聊天接口测试报告', '', `- 时间：${new Date().toLocaleString()}`, `- 结论：${pass ? '✅ 全部通过' : '❌ 有问题'}（${checks.filter(c => c.ok).length}/${checks.length}）`, '',
  ...checks.map(c => `- ${c.ok ? '✅' : '❌'} ${c.text}${c.ok || !c.detail ? '' : `　\`${String(c.detail).slice(0, 300).replace(/`/g, "'")}\``}`)];
if (fatal) L.push('', '## 测试出错', '', '```', fatal, '```');
L.push('', '## 服务器日志（最后 30 行）', '', '```', ...srvLog.slice(-30), '```');
const dir = join(ROOT, 'tools', 'reports'); mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
writeFileSync(join(dir, `apitest-${stamp}.md`), L.join('\n'), 'utf8');
log(`报告：tools/reports/apitest-${stamp}.md（${checks.filter(c => c.ok).length}/${checks.length} 通过）`);
process.exit(fatal ? 2 : pass ? 0 : 1);
