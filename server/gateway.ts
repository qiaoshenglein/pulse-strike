// 联网网关（M5e，`--serve`）：一个端口对外提供
//   /ws?create=1      创建房间：启动（或拿一个预先启动好的）房间进程，把这个连接交给它
//   /ws?room=1234     加入 / 重连：交给那个房间的进程
//   /rooms            现在有哪些房间（JSON）
//   /stats[?room=]    某个房间的运行情况（只有一个房间时可以不写 room）；/stats/reset 清零所有房间的统计
//   /                 游戏页面（dist/ 目录，先 npm run build）
// 每个房间一个独立的 Node 进程（server/net-server.ts 的 --room-child 模式）：游戏代码是单例，一个进程只能跑一局。
// 网关自己不加载游戏代码（很轻）；玩家连接的底层 TCP 套接字直接交给房间进程，之后的消息不经过网关。
//
//   /api/…            玩家账号（v9.9，见 server/admin.ts）
//   /admin            后台管理（负载监控、房间管理、玩家账号管理…）
// 参数：--port 8080 · --max-rooms 4（同时最多几个房间，每个约 150~250MB 内存；后台里也能改）· --static dist · --data data（账号等数据存放的目录）
//   --admin-pass 密码（或者环境变量 PULSE_ADMIN_PASS；都不给的话第一次启动时随机生成一个，打印在日志里）· 其余参数（--lag、--test-* …）原样传给每个房间进程
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fork, type ChildProcess } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { DEFAULT_PORT, MAX_PLAYERS } from '../src/net/proto';
import { Store } from './accounts';
import { handleApi, startSampler, loadAdminHtml, clientIp, type GatewayCtx, type RoomView, type RoomBrief, type RoomPlayer } from './admin';

const argv = process.argv.slice(2);
const arg = (k: string, d: string) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const PORT = Number(arg('port', String(DEFAULT_PORT))) || DEFAULT_PORT;
const MAX_ROOMS_ARG = Math.max(1, Number(arg('max-rooms', '4')) || 4);
const ROOT = (() => { let d = dirname(fileURLToPath(import.meta.url)); for (let i = 0; i < 6; i++) { if (existsSync(join(d, 'package.json'))) return d; d = resolve(d, '..'); } return process.cwd(); })();
const STATIC = resolve(ROOT, arg('static', 'dist'));
const DATA = resolve(ROOT, arg('data', 'data'));
let store: Store;
const maxRooms = () => store?.config.maxRooms ?? MAX_ROOMS_ARG;
const BOOT = resolve(process.argv[1]);
/** 传给房间进程的参数：去掉网关自己的 */
const PASS = (() => { const out: string[] = []; const own = new Set(['--serve', '--port', '--max-rooms', '--static', '--data', '--admin-pass']); for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (own.has(a)) { if (a !== '--serve' && argv[i + 1] && !argv[i + 1].startsWith('--')) i++; continue; } out.push(a); } return out; })();
const log = (s: string) => console.log(`[网关 ${new Date().toLocaleTimeString()}] ${s}`);

// ---------- 房间进程 ----------
interface Room {
  code: string; proc: ChildProcess; pid: number; ready: Promise<void>; started: number;
  info: { state: string; chapter: number; players: RoomPlayer[] } | null;
  brief: RoomBrief | null;
}
const rooms = new Map<string, Room>();
let spare: Room | null = null;   // 预先启动好的一个（创建房间时不用等加载游戏代码）
let rpcId = 0;
const rpc = new Map<number, (d: unknown) => void>();

function spawnRoom(): Room {
  const proc = fork(BOOT, ['--room-child', ...PASS], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  let ok: () => void = () => {};
  const r: Room = { code: '', proc, pid: proc.pid ?? 0, ready: new Promise<void>(res => { ok = res; }), started: Date.now(), info: null, brief: null };
  proc.on('message', (m: any) => {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ready') ok();
    else if (m.t === 'info') r.info = m;
    else if (m.t === 'stats' || m.t === 'brief') { const f = rpc.get(m.id); if (f) { rpc.delete(m.id); f(m.data); } }
    else if (m.t === 'closed') { if (r.code) { rooms.delete(r.code); store?.ev('roomClose', `房间 ${r.code} 关闭：${m.reason || ''}`); } }
    // 房间进程报来的战绩（联机打通一章 / 中途离开时的游戏时长）：记到账号上
    else if (m.t === 'result' && store) { const a = store.accounts.get(String(m.id)); if (a) store.addResult(a, { chapter: Number(m.chapter), secs: Number(m.secs), kills: Number(m.kills), online: true }); }
    else if (m.t === 'play' && store) { const a = store.accounts.get(String(m.id)); if (a) store.addPlay(a, Number(m.secs)); }
    else if (m.t === 'ev' && store) store.ev(String(m.type || 'room'), `房间 ${r.code}：${String(m.text || '')}`);
    else if (m.t === 'chat' && store && m.m) { const c = m.m; store.chatLog({ t: Number(c.t) || Date.now(), room: r.code, name: String(c.name || ''), acctId: String(c.acctId || ''), guest: !!c.guest, text: String(c.text || '').slice(0, 200), sys: !!c.sys, slot: Number(c.slot) }); }
  });
  proc.on('exit', (code) => {
    if (r.code && rooms.get(r.code) === r) { rooms.delete(r.code); log(`房间 ${r.code} 的进程结束（${code === 0 ? '正常' : '退出码 ' + code}），还剩 ${rooms.size} 个房间`); }
    if (spare === r) spare = null;
  });
  proc.on('error', (e) => log('房间进程出错：' + e));
  return r;
}
function keepSpare() { if (!spare && rooms.size < maxRooms()) spare = spawnRoom(); }
function newCode() { for (let k = 0; k < 200; k++) { const c = String(1000 + Math.floor(Math.random() * 9000)); if (!rooms.has(c)) return c; } return String(Date.now() % 9000 + 1000); }
async function createRoom(): Promise<Room> {
  const r = spare || spawnRoom(); spare = null;
  r.code = newCode(); rooms.set(r.code, r);
  await r.ready;
  r.proc.send({ t: 'assign', code: r.code, chat: chatCfg() });
  log(`创建房间 ${r.code}（进程 ${r.pid}），现在 ${rooms.size}/${maxRooms()} 个房间`);
  store?.ev('roomCreate', `创建房间 ${r.code}`);
  setTimeout(keepSpare, 500);
  return r;
}

// ---------- WebSocket：按房间号把连接交给房间进程 ----------
const errWss = new WebSocketServer({ noServer: true });
/** 网关自己回一条错误消息再关掉（房间不存在、房间满了…） */
function reject(req: IncomingMessage, sock: Duplex, head: Buffer, msg: string) {
  errWss.handleUpgrade(req, sock, head, (ws) => { ws.send(JSON.stringify({ t: 'err', msg, fatal: true })); setTimeout(() => ws.close(), 100); });
}
function handOff(r: Room, req: IncomingMessage, sock: Duplex, head: Buffer, acct: { id: string; name: string; muteUntil: number; muteReason: string } | null) {
  if (!r.proc.connected) { reject(req, sock, head, '房间已经关了'); return; }
  // 把底层 TCP 套接字交给房间进程（之后网关这边不再管它）；握手用的请求头、账号、IP 一起带过去
  r.proc.send({ t: 'conn', url: req.url, method: req.method, headers: req.headers, head: head.toString('base64'), acct, ip: clientIp(req) }, sock as any, (e) => { if (e) { log('交接连接失败：' + e.message); try { sock.destroy(); } catch { /* 忽略 */ } } });
}
async function onUpgrade(req: IncomingMessage, sock: Duplex, head: Buffer) {
  const u = new URL(req.url || '/', 'http://x');
  if (u.pathname !== '/ws') { sock.destroy(); return; }
  sock.on('error', () => { /* 忽略：客户端在交接前断开 */ });
  // 账号：地址里带了登录令牌就认出是谁；被封禁的不让进；服务器要求登录时游客不让进
  const tok = u.searchParams.get('auth'), a = tok ? store.bySession(tok) : null;
  if (tok && !a) { reject(req, sock, head, '登录已过期：请重新登录（右上角），或者退出登录用游客身份联机'); return; }
  if (a && store.isBanned(a)) { reject(req, sock, head, store.banText(a)); return; }
  if (!a && !store.config.allowGuestsOnline) { reject(req, sock, head, '这台服务器要求登录后才能联机：点右上角「游客」登录或注册'); return; }
  const acct = a ? { id: a.id, name: a.name, muteUntil: store.muted(a) ? a.mute!.until : 0, muteReason: store.muted(a) ? a.mute!.reason : '' } : null;
  if (u.searchParams.get('create') === '1') {
    if (store.config.maintenance) { reject(req, sock, head, '服务器维护中，暂时不能创建房间'); return; }
    if (rooms.size >= maxRooms()) { reject(req, sock, head, `服务器上的房间满了（最多同时 ${maxRooms()} 个），请稍后再试，或者加入朋友的房间`); return; }
    try { handOff(await createRoom(), req, sock, head, acct); } catch (e) { reject(req, sock, head, '创建房间失败：' + e); }
    return;
  }
  const code = u.searchParams.get('room') || '';
  const r = rooms.get(code);
  if (!code) { reject(req, sock, head, '游戏版本和服务器不一致，请刷新页面'); return; }
  if (!r) { reject(req, sock, head, '房间号不对（或者房间已经关了）'); return; }
  await r.ready;
  handOff(r, req, sock, head, acct);
}

// ---------- HTTP ----------
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json', '.webp': 'image/webp' };
const json = (res: ServerResponse, d: unknown, code = 200) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }); res.end(JSON.stringify(d)); };
function ask(r: Room, timeout = 2500): Promise<unknown> {
  return new Promise(res => {
    if (!r.proc.connected) { res(null); return; }
    const id = ++rpcId; rpc.set(id, res); r.proc.send({ t: 'stats', id });
    setTimeout(() => { if (rpc.delete(id)) res(null); }, timeout);
  });
}
async function serveHttp(req: IncomingMessage, res: ServerResponse) {
  const u = new URL(req.url || '/', 'http://x'), path = u.pathname;
  if (await handleApi(ctx, req, res, path, u.searchParams)) return;
  // 公开的房间列表：不带 IP、账号 ID（详细信息在后台）
  if (path === '/rooms') {
    json(res, { maxRooms: maxRooms(), maxPlayers: MAX_PLAYERS, rssMB: Math.round(process.memoryUsage().rss / 1048576), spare: !!spare,
      rooms: [...rooms.values()].map(r => ({ code: r.code, pid: r.pid, secs: Math.round((Date.now() - r.started) / 1000), state: r.info?.state || 'starting', chapter: r.info?.chapter || 0,
        players: (r.info?.players || []).map(p => ({ name: p.name, hero: p.hero, conn: p.conn, host: p.host, guest: p.guest })) })) });
    return;
  }
  // 调试用的详细运行情况：只给本机（联网自动测试）
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
  if ((path === '/stats' || path === '/stats/reset') && !local) { json(res, { error: '只能在服务器本机访问；运行情况请看后台 /admin' }, 403); return; }
  if (path === '/stats/reset') { for (const r of rooms.values()) if (r.proc.connected) r.proc.send({ t: 'reset' }); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
  if (path === '/stats') {
    const code = u.searchParams.get('room'), list = [...rooms.values()];
    const r = code ? rooms.get(code) : list.length === 1 ? list[0] : list.find(x => x.info?.state === 'game') || list[0];
    if (!r) { json(res, { error: '没有房间' }, 404); return; }
    const d = await ask(r); if (!d) { json(res, { error: '房间进程没有响应' }, 504); return; }
    json(res, { ...(d as object), gateway: { rooms: rooms.size, maxRooms: maxRooms(), rssMB: Math.round(process.memoryUsage().rss / 1048576) } });
    return;
  }
  if (!existsSync(join(STATIC, 'index.html'))) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`脉冲突击联网服务器在运行（端口 ${PORT}，${rooms.size} 个房间）。\n还没有游戏页面：先在项目目录运行 npm run build（生成 dist/）。\n也可以用 npm run dev 打开游戏，在「联机」页把服务器填成 ws://这台机器的地址:${PORT}/ws`);
    return;
  }
  let f = normalize(join(STATIC, decodeURIComponent(path === '/' ? '/index.html' : path)));
  if (!f.startsWith(STATIC)) { res.writeHead(403); res.end(); return; }
  if (!existsSync(f) || statSync(f).isDirectory()) f = join(STATIC, 'index.html');
  const ext = extname(f), immutable = /[.-][A-Za-z0-9_-]{8,}\.(js|css)$/.test(f);   // Vite 构建的带哈希文件名：可以长期缓存
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-cache' : immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' });
  res.end(readFileSync(f));
}

// ---------- 后台用的接口 ----------
function askBrief(r: Room, timeout = 2000): Promise<RoomBrief | null> {
  return new Promise(res => {
    if (!r.proc.connected) { res(null); return; }
    const id = ++rpcId; rpc.set(id, (d) => res(d as RoomBrief)); r.proc.send({ t: 'brief', id });
    setTimeout(() => { if (rpc.delete(id)) res(null); }, timeout);
  });
}
const send = (r: Room, m: unknown) => { if (r.proc.connected) { r.proc.send(m as any); return true; } return false; };
let adminHtml = '';
const chatCfg = () => ({ on: store?.config.chatOn !== false, filter: store?.config.chatFilter || [] });
const ctx: GatewayCtx = {
  get store() { return store; }, startedAt: Date.now(),
  get adminHtml() { return adminHtml; },
  rooms: (): RoomView[] => [...rooms.values()].filter(r => r.code).map(r => ({ code: r.code, pid: r.pid, started: r.started, state: r.info?.state || 'starting', chapter: r.info?.chapter || 0, players: r.info?.players || [], brief: r.brief, chat: store.chat.filter(m => m.room === r.code).slice(-8) })),
  spare: () => !!spare,
  closeRoom: (code, reason) => { const r = rooms.get(code); return !!r && send(r, { t: 'shutdown', reason }); },
  kick: (code, slot, reason) => { const r = rooms.get(code); return !!r && send(r, { t: 'kick', slot, reason }); },
  kickAccount: (id, reason) => { for (const r of rooms.values()) send(r, { t: 'kickAcct', id, reason }); },
  mute: (m) => { for (const r of rooms.values()) if (!m.code || r.code === m.code || m.acctId) send(r, { t: 'mute', ...m }); },
  pushChatCfg: () => { for (const r of rooms.values()) send(r, { t: 'cfg', chat: chatCfg() }); },
  announce: (code, text) => { let n = 0; for (const r of rooms.values()) if (!code || r.code === code) if (send(r, { t: 'announce', text })) n++; return n; },
  refreshBriefs: async () => { await Promise.all([...rooms.values()].filter(r => r.code).map(async r => { const b = await askBrief(r); if (b) r.brief = b; })); },
};

export function startGateway() {
  store = new Store(DATA, { adminPass: arg('admin-pass', '') || process.env.PULSE_ADMIN_PASS || '', maxRooms: MAX_ROOMS_ARG });
  if (argv.includes('--max-rooms')) { store.config.maxRooms = MAX_ROOMS_ARG; store.saveConfig(); }   // 命令行明确给了：以命令行为准
  adminHtml = loadAdminHtml(ROOT);
  const flushStore = () => { try { store.flush(); } catch { /* 忽略 */ } };
  process.on('exit', flushStore);
  startSampler(ctx);
  const http = createServer((req, res) => { serveHttp(req, res).catch(e => { log('HTTP 出错：' + e); try { res.writeHead(500); res.end(); } catch { /* 忽略 */ } }); });
  http.on('upgrade', (req, sock, head) => { onUpgrade(req, sock, head).catch(e => { log('连接出错：' + e); try { sock.destroy(); } catch { /* 忽略 */ } }); });
  http.on('error', (e: any) => { log(e?.code === 'EADDRINUSE' ? `端口 ${PORT} 被占用了：关掉别的服务器，或者用 --port 换一个` : '服务器出错：' + e); process.exit(1); });
  http.listen(PORT, () => {
    log(`联网服务器已启动：ws://localhost:${PORT}/ws（房间列表：http://localhost:${PORT}/rooms，运行情况：http://localhost:${PORT}/stats）`);
    log(`同时最多 ${maxRooms()} 个房间（后台或 --max-rooms 改），每个房间一个进程`);
    log(`后台管理：http://localhost:${PORT}/admin · 账号 ${store.accounts.size} 个 · 数据目录 ${DATA}`);
    if (store.generatedAdminPass) log(`★ 第一次启动，已随机生成后台管理员密码：${store.generatedAdminPass}（登录后台后请改成你自己的；也可以用 --admin-pass 或环境变量 PULSE_ADMIN_PASS 指定）`);
    if (existsSync(join(STATIC, 'index.html'))) log(`游戏页面：http://localhost:${PORT}/`);
    else log('还没有游戏页面（dist/）：npm run build 之后这里就能直接玩');
    keepSpare();
  });
  // 关服：通知所有房间
  const stop = () => { log('关闭中…'); flushStore(); for (const r of rooms.values()) if (r.proc.connected) r.proc.send({ t: 'shutdown', reason: '服务器关闭' }); spare?.proc.kill(); setTimeout(() => process.exit(0), 800); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
