// 网关的 HTTP 接口（v9.9）
//   玩家：/api/info（公告等，公开）· /api/register · /api/login · /api/logout · /api/me · /api/progress（GET / PUT）· /api/result（单机打通一章）
//   后台：/admin（管理页面）· /admin/api/…（要先用管理员密码登录；登录后是一个 HttpOnly 的 cookie）
//     概览（负载、历史曲线）· 房间（查看、踢人、关闭、公告）· 玩家账号（搜索、详情、封禁 / 解封、重置密码、删除）· 设置 · 操作记录
// 玩家接口允许跨域（游戏页面可能是 npm run dev 开的，端口不一样），用 Authorization: Bearer 令牌；后台只认同源 cookie
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { cpus, totalmem, freemem, loadavg } from 'node:os';
import { randomBytes } from 'node:crypto';
import type { Store, Account } from './accounts';

export interface RoomPlayer { slot: number; name: string; hero: string; conn: boolean; host: boolean; guest: boolean; acctId: string; ip: string; rtt: number; ai?: boolean }
export interface RoomBrief { tick: { p50: number; p95: number; max: number }; rssMB: number; cpu: number; mode: string; chapter: number; step: number; steps: number; text: string; enemies: number; secs: number; kbpsOut: number; players: { slot: number; rtt: number; kbps: number }[] }
export interface RoomView { code: string; pid: number; started: number; state: string; chapter: number; players: RoomPlayer[]; brief: RoomBrief | null; chat?: { t: number; name: string; text: string; sys?: boolean; guest: boolean }[] }
export interface GatewayCtx {
  store: Store; startedAt: number;
  rooms(): RoomView[];
  spare(): boolean;
  closeRoom(code: string, reason: string): boolean;
  kick(code: string, slot: number, reason: string): boolean;
  kickAccount(id: string, reason: string): void;
  announce(code: string | null, text: string): number;
  mute(m: { code?: string; slot?: number; acctId?: string; until: number; reason: string }): void;
  pushChatCfg(): void;
  refreshBriefs(): Promise<void>;
  adminHtml: string;
}

// ---------- 小工具 ----------
const json = (res: ServerResponse, d: unknown, code = 200, extra: Record<string, string> = {}) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }); res.end(JSON.stringify(d));
};
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS' };
function body(req: IncomingMessage, limit = 64 * 1024): Promise<any> {
  return new Promise((res, rej) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > limit) { rej(new Error('请求太大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!n) { res({}); return; } try { res(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { rej(new Error('格式不对')); } });
    req.on('error', rej);
  });
}
/** 客户端 IP：nginx 反向代理时（连接来自本机）用 X-Forwarded-For 的第一个 */
export function clientIp(req: IncomingMessage) {
  const ra = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (ra === '127.0.0.1' || ra === '::1') && xf ? xf : ra;
}
const bearer = (req: IncomingMessage) => { const h = String(req.headers.authorization || ''); return h.startsWith('Bearer ') ? h.slice(7).trim() : ''; };
const cookie = (req: IncomingMessage, k: string) => { for (const p of String(req.headers.cookie || '').split(';')) { const [a, ...b] = p.trim().split('='); if (a === k) return decodeURIComponent(b.join('=')); } return ''; };

/** 失败次数限制：同一个 IP 在 windowMs 里最多失败 max 次 */
class Limiter {
  private m = new Map<string, { n: number; t0: number }>();
  constructor(private max: number, private windowMs: number) {}
  blocked(ip: string) { const r = this.m.get(ip); if (!r) return false; if (Date.now() - r.t0 > this.windowMs) { this.m.delete(ip); return false; } return r.n >= this.max; }
  hit(ip: string) { const r = this.m.get(ip); if (!r || Date.now() - r.t0 > this.windowMs) this.m.set(ip, { n: 1, t0: Date.now() }); else r.n++; }
  clear(ip: string) { this.m.delete(ip); }
}
const loginFails = new Limiter(10, 5 * 60000), adminFails = new Limiter(5, 10 * 60000), registers = new Limiter(5, 3600000);

// ---------- 负载采样：每 5 秒一次，保留 1 小时（720 个点）；每分钟一次，保留 24 小时 ----------
export interface Sample { t: number; cpu: number; mem: number; rooms: number; players: number; guests: number; tick: number }
const hist5s: Sample[] = [], hist1m: Sample[] = [];
let lastCpu = cpus().map(c => c.times), minuteAcc: Sample[] = [];
function sysCpu() {
  const now = cpus().map(c => c.times); let idle = 0, total = 0;
  now.forEach((t, i) => { const p = lastCpu[i] || t; const d = (k: keyof typeof t) => t[k] - p[k]; const tot = d('user') + d('nice') + d('sys') + d('idle') + d('irq'); total += tot; idle += d('idle'); });
  lastCpu = now; return total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : 0;
}
export function startSampler(ctx: GatewayCtx) {
  const tick = async () => {
    try { await ctx.refreshBriefs(); } catch { /* 有房间没响应：用上次的数据 */ }
    const rs = ctx.rooms(), ps = rs.flatMap(r => r.players.filter(p => p.conn));
    const s: Sample = { t: Date.now(), cpu: sysCpu(), mem: Math.round((totalmem() - freemem()) / 1048576), rooms: rs.length, players: ps.length, guests: ps.filter(p => p.guest).length,
      tick: Math.max(0, ...rs.map(r => r.brief?.tick.p95 ?? 0)) };
    hist5s.push(s); if (hist5s.length > 720) hist5s.shift();
    minuteAcc.push(s);
    if (minuteAcc.length >= 12) {
      const a = minuteAcc, avg = (k: keyof Sample) => Math.round(a.reduce((x, y) => x + (y[k] as number), 0) / a.length * 10) / 10;
      hist1m.push({ t: s.t, cpu: avg('cpu'), mem: avg('mem'), rooms: Math.max(...a.map(x => x.rooms)), players: Math.max(...a.map(x => x.players)), guests: Math.max(...a.map(x => x.guests)), tick: Math.max(...a.map(x => x.tick)) });
      if (hist1m.length > 1440) hist1m.shift(); minuteAcc = [];
    }
  };
  setTimeout(tick, 1000); setInterval(tick, 5000);
}

// ---------- 路由 ----------
const adminSessions = new Map<string, number>();   // 令牌 → 过期时间
const ADMIN_HOURS = 12;
function isAdmin(req: IncomingMessage) { const t = cookie(req, 'ps_admin'); const e = t ? adminSessions.get(t) : 0; if (!e) return false; if (e < Date.now()) { adminSessions.delete(t); return false; } return true; }

/** 处理 /api/* 和 /admin*；返回 false 表示不是这里管的路径 */
export async function handleApi(ctx: GatewayCtx, req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): Promise<boolean> {
  const S = ctx.store, ip = clientIp(req), method = req.method || 'GET';
  // ================= 玩家 =================
  if (path.startsWith('/api/')) {
    if (method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return true; }
    const ok = (d: unknown) => json(res, d, 200, CORS), fail = (code: number, error: string) => json(res, { error }, code, CORS);
    const me = (): Account | null => { const a = S.bySession(bearer(req)); return a; };
    try {
      if (path === '/api/info') { ok({ notice: S.config.notice, allowRegister: S.config.allowRegister, allowGuestsOnline: S.config.allowGuestsOnline, maintenance: S.config.maintenance }); return true; }
      if (path === '/api/register' && method === 'POST') {
        if (registers.blocked(ip)) { fail(429, '注册太频繁了，过一会儿再试'); return true; }
        const b = await body(req); const r = await S.register(String(b.name || ''), String(b.pass || ''), ip);
        if (typeof r === 'string') { fail(400, r); return true; }
        registers.hit(ip);
        ok({ token: S.newSession(r), me: S.publicMe(r) }); return true;
      }
      if (path === '/api/login' && method === 'POST') {
        if (loginFails.blocked(ip)) { fail(429, '失败次数太多，5 分钟后再试'); return true; }
        const b = await body(req); const r = await S.login(String(b.name || ''), String(b.pass || ''), ip);
        if (typeof r === 'string') { if (!r.startsWith('账号已被封禁')) loginFails.hit(ip); fail(r.startsWith('账号已被封禁') ? 403 : 401, r); return true; }
        loginFails.clear(ip);
        ok({ token: S.newSession(r), me: S.publicMe(r) }); return true;
      }
      if (path === '/api/logout' && method === 'POST') { S.endSession(bearer(req)); ok({ ok: true }); return true; }
      // 下面的都要登录
      const a = me();
      if (!a) { fail(401, '登录已过期，请重新登录'); return true; }
      if (S.isBanned(a)) { fail(403, S.banText(a)); return true; }
      if (path === '/api/me') { ok({ me: S.publicMe(a) }); return true; }
      if (path === '/api/progress' && method === 'GET') { ok({ progress: a.progress }); return true; }
      if (path === '/api/progress' && method === 'PUT') {
        const b = await body(req), un = Math.max(1, Math.min(5, Math.floor(Number(b.unlocked) || 1))), d = ['easy', 'normal', 'hard'].includes(b.difficulty) ? b.difficulty : 'normal';
        a.progress = { unlocked: Math.max(un, a.progress?.unlocked ?? 1), difficulty: d, updated: Date.now() }; S.save();
        ok({ progress: a.progress }); return true;
      }
      if (path === '/api/result' && method === 'POST') {
        const b = await body(req); S.addResult(a, { chapter: Number(b.chapter), secs: Number(b.secs), kills: Number(b.kills), online: false });
        ok({ me: S.publicMe(a) }); return true;
      }
      fail(404, '没有这个接口'); return true;
    } catch (e: any) { fail(400, e?.message || String(e)); return true; }
  }
  // ================= 后台 =================
  if (path === '/admin' || path === '/admin/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }); res.end(ctx.adminHtml); return true;
  }
  if (!path.startsWith('/admin/api/')) return false;
  const ok = (d: unknown) => json(res, d), fail = (code: number, error: string) => json(res, { error }, code);
  const sub = path.slice('/admin/api/'.length);
  try {
    if (sub === 'login' && method === 'POST') {
      if (adminFails.blocked(ip)) { fail(429, '失败次数太多，10 分钟后再试'); return true; }
      const b = await body(req);
      if (!(await S.checkAdmin(String(b.pass || '')))) { adminFails.hit(ip); S.ev('adminFail', '后台登录失败', ip); fail(401, '密码不对'); return true; }
      adminFails.clear(ip);
      const t = randomBytes(24).toString('base64url'); adminSessions.set(t, Date.now() + ADMIN_HOURS * 3600000);
      S.ev('admin', '管理员登录', ip);
      json(res, { ok: true }, 200, { 'set-cookie': `ps_admin=${t}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${ADMIN_HOURS * 3600}` }); return true;
    }
    if (!isAdmin(req)) { fail(401, '请先登录'); return true; }
    // 写操作要带这个头（配合 SameSite cookie 防止别的网站代你点按钮）
    if (method !== 'GET' && req.headers['x-admin'] !== '1') { fail(403, '缺少请求头'); return true; }
    if (sub === 'logout' && method === 'POST') { adminSessions.delete(cookie(req, 'ps_admin')); json(res, { ok: true }, 200, { 'set-cookie': 'ps_admin=; Path=/admin; Max-Age=0' }); return true; }

    // ---------- 概览 ----------
    if (sub === 'overview') {
      const rs = ctx.rooms(), ps = rs.flatMap(r => r.players);
      const online = ps.filter(p => p.conn);
      ok({
        now: Date.now(), uptime: Math.round((Date.now() - ctx.startedAt) / 1000), node: process.version, platform: `${process.platform} ${process.arch}`,
        cpu: { cores: cpus().length, model: cpus()[0]?.model || '', percent: hist5s[hist5s.length - 1]?.cpu ?? 0, load: loadavg().map(x => Math.round(x * 100) / 100) },
        mem: { totalMB: Math.round(totalmem() / 1048576), usedMB: Math.round((totalmem() - freemem()) / 1048576), gatewayMB: Math.round(process.memoryUsage().rss / 1048576), roomsMB: Math.round(rs.reduce((a, r) => a + (r.brief?.rssMB ?? 0), 0)) },
        rooms: { count: rs.length, max: S.config.maxRooms, playing: rs.filter(r => r.state === 'game').length, spare: ctx.spare() },
        players: { online: online.length, guests: online.filter(p => p.guest).length, accounts: online.filter(p => !p.guest).length, ai: ps.filter(p => p.ai).length },
        accounts: { total: S.accounts.size, banned: [...S.accounts.values()].filter(a => S.isBanned(a)).length, today: [...S.accounts.values()].filter(a => Date.now() - a.created < 86400000).length, active24h: [...S.accounts.values()].filter(a => Date.now() - a.lastLogin < 86400000).length },
        worstTick: Math.max(0, ...rs.map(r => r.brief?.tick.p95 ?? 0)),
        bandwidthKBps: Math.round(rs.reduce((a, r) => a + (r.brief?.kbpsOut ?? 0), 0) * 10) / 10,
        settings: { ...S.config, adminSalt: undefined, adminHash: undefined },
      });
      return true;
    }
    if (sub === 'history') { ok({ range: query.get('range') === '24h' ? '24h' : '1h', samples: query.get('range') === '24h' ? hist1m : hist5s }); return true; }

    // ---------- 房间 ----------
    if (sub === 'rooms') { ok({ rooms: ctx.rooms() }); return true; }
    let m = sub.match(/^rooms\/(\d{4})\/(close|kick|announce|mute)$/);
    if (m && method === 'POST') {
      const [, code, act] = m, b = await body(req);
      if (act === 'close') { const r = ctx.closeRoom(code, String(b.reason || '管理员关闭了房间')); S.ev('roomClose', `关闭房间 ${code}`, ip); r ? ok({ ok: true }) : fail(404, '没有这个房间'); return true; }
      if (act === 'kick') { const r = ctx.kick(code, Number(b.slot), String(b.reason || '你被管理员移出了房间')); S.ev('kick', `从房间 ${code} 踢出座位 ${b.slot}${b.reason ? '：' + b.reason : ''}`, ip); r ? ok({ ok: true }) : fail(404, '没有这个房间'); return true; }
      if (act === 'mute') {
        // 禁言房间里的某个座位：登录的玩家记到账号上（换房间也有效），游客只在这个房间有效
        const slot = Number(b.slot), mins = Math.max(0, Number(b.minutes) || 0), reason = String(b.reason || '').slice(0, 100);
        const p = ctx.rooms().find(r => r.code === code)?.players.find(x => x.slot === slot);
        if (!p) { fail(404, '没有这个玩家'); return true; }
        const until = mins ? Date.now() + mins * 60000 : 0;
        const acc = p.acctId ? S.accounts.get(p.acctId) : null;
        if (acc) { acc.mute = until ? { until, reason, at: Date.now() } : null; S.save(); }
        ctx.mute({ code, slot, acctId: p.acctId || undefined, until, reason });
        S.ev(until ? 'mute' : 'unmute', `${until ? `禁言 ${p.name} ${mins} 分钟` : `解除 ${p.name} 的禁言`}（房间 ${code}）${reason ? '：' + reason : ''}`, ip);
        ok({ ok: true }); return true;
      }
      if (act === 'announce') { const text = String(b.text || '').trim().slice(0, 200); if (!text) { fail(400, '公告是空的'); return true; } const n = ctx.announce(code, text); S.ev('announce', `向房间 ${code} 发公告：${text}`, ip); ok({ sent: n }); return true; }
    }
    if (sub === 'announce' && method === 'POST') {
      const b = await body(req), text = String(b.text || '').trim().slice(0, 200); if (!text) { fail(400, '公告是空的'); return true; }
      const n = ctx.announce(null, text); S.ev('announce', `向所有房间发公告：${text}`, ip); ok({ sent: n }); return true;
    }

    // ---------- 玩家账号 ----------
    const onlineOf = () => { const m = new Map<string, string>(); for (const r of ctx.rooms()) for (const p of r.players) if (p.acctId && p.conn) m.set(p.acctId, r.code); return m; };
    if (sub === 'accounts') {
      const q = (query.get('q') || '').trim().toLowerCase(), filter = query.get('filter') || 'all', sort = query.get('sort') || 'lastLogin';
      const page = Math.max(1, Number(query.get('page')) || 1), size = Math.min(100, Math.max(10, Number(query.get('size')) || 30));
      const on = onlineOf();
      let list = [...S.accounts.values()];
      if (q) list = list.filter(a => a.key.includes(q) || a.id.startsWith(q) || a.lastIp.includes(q));
      if (filter === 'banned') list = list.filter(a => S.isBanned(a));
      if (filter === 'online') list = list.filter(a => on.has(a.id));
      const key: Record<string, (a: Account) => number | string> = { lastLogin: a => -a.lastLogin, created: a => -a.created, name: a => a.key, play: a => -a.stats.playSecs, kills: a => -a.stats.kills };
      const kf = key[sort] || key.lastLogin; list.sort((a, b) => { const x = kf(a), y = kf(b); return x < y ? -1 : x > y ? 1 : 0; });
      ok({ total: list.length, page, size, accounts: list.slice((page - 1) * size, page * size).map(a => S.adminView(a, on.get(a.id) ?? null)) });
      return true;
    }
    m = sub.match(/^accounts\/([0-9a-f]{16})(?:\/(ban|unban|reset-password|mute))?$/);
    if (m) {
      const a = S.accounts.get(m[1]); if (!a) { fail(404, '没有这个账号'); return true; }
      const act = m[2];
      if (!act && method === 'GET') { ok({ account: S.adminView(a, onlineOf().get(a.id) ?? null), events: S.events.filter(e => e.text.includes(a.name)).slice(-50) }); return true; }
      if (!act && method === 'DELETE') { ctx.kickAccount(a.id, '你的账号已被删除'); S.remove(a); S.ev('delete', `删除账号 ${a.name}`, ip); ok({ ok: true }); return true; }
      if (act === 'ban' && method === 'POST') {
        const b = await body(req), hours = Math.max(0, Number(b.hours) || 0), reason = String(b.reason || '').trim().slice(0, 100) || '违反规则';
        a.banned = { reason, until: hours ? Date.now() + hours * 3600000 : 0, by: 'admin', at: Date.now() };
        S.endAllSessions(a.id); S.save(); ctx.kickAccount(a.id, S.banText(a));
        S.ev('ban', `封禁 ${a.name}（${hours ? hours + ' 小时' : '永久'}）：${reason}`, ip); ok({ account: S.adminView(a, null) }); return true;
      }
      if (act === 'mute' && method === 'POST') {
        const b = await body(req), mins = Math.max(0, Number(b.minutes) || 0), reason = String(b.reason || '').slice(0, 100), until = mins ? Date.now() + mins * 60000 : 0;
        a.mute = until ? { until, reason, at: Date.now() } : null; S.save(); ctx.mute({ acctId: a.id, until, reason });
        S.ev(until ? 'mute' : 'unmute', until ? `禁言 ${a.name} ${mins} 分钟${reason ? '：' + reason : ''}` : `解除 ${a.name} 的禁言`, ip);
        ok({ account: S.adminView(a, null) }); return true;
      }
      if (act === 'unban' && method === 'POST') { a.banned = null; S.save(); S.ev('unban', `解封 ${a.name}`, ip); ok({ account: S.adminView(a, null) }); return true; }
      if (act === 'reset-password' && method === 'POST') { const pass = await S.resetPassword(a); S.ev('resetPass', `重置 ${a.name} 的密码`, ip); ok({ password: pass }); return true; }
    }

    // ---------- 设置 ----------
    if (sub === 'settings' && method === 'PUT') {
      const b = await body(req), c = S.config, changes: string[] = [];
      if (b.maxRooms !== undefined) { const n = Math.max(1, Math.min(32, Math.floor(Number(b.maxRooms) || 1))); if (n !== c.maxRooms) { c.maxRooms = n; changes.push(`房间上限 ${n}`); } }
      for (const [k, label] of [['allowGuestsOnline', '游客联机'], ['allowRegister', '开放注册'], ['maintenance', '维护模式']] as const) if (typeof b[k] === 'boolean' && b[k] !== c[k]) { c[k] = b[k]; changes.push(`${label} ${b[k] ? '开' : '关'}`); }
      if (typeof b.chatOn === 'boolean' && b.chatOn !== c.chatOn) { c.chatOn = b.chatOn; changes.push(`聊天 ${b.chatOn ? '开' : '关'}`); }
      if (typeof b.chatFilter === 'string' || Array.isArray(b.chatFilter)) {
        const list = (Array.isArray(b.chatFilter) ? b.chatFilter : String(b.chatFilter).split(/[,，\n]/)).map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 500);
        if (list.join('|') !== c.chatFilter.join('|')) { c.chatFilter = [...new Set(list)] as string[]; changes.push(`屏蔽词 ${c.chatFilter.length} 个`); }
      }
      if (typeof b.notice === 'string' && b.notice.slice(0, 200) !== c.notice) { c.notice = b.notice.slice(0, 200); changes.push(`首页公告「${c.notice || '（清空）'}」`); }
      S.saveConfig(); if (changes.length) S.ev('settings', '修改设置：' + changes.join('，'), ip);
      ctx.pushChatCfg();
      ok({ settings: { ...c, adminSalt: undefined, adminHash: undefined } }); return true;
    }
    if (sub === 'password' && method === 'POST') {
      const b = await body(req);
      if (!(await S.checkAdmin(String(b.old || '')))) { fail(400, '原密码不对'); return true; }
      if (String(b.pass || '').length < 8) { fail(400, '新密码至少 8 位'); return true; }
      await S.setAdminPass(String(b.pass)); adminSessions.clear(); S.ev('admin', '修改管理员密码', ip);
      json(res, { ok: true }, 200, { 'set-cookie': 'ps_admin=; Path=/admin; Max-Age=0' }); return true;
    }
    if (sub === 'chat') {
      const q = (query.get('q') || '').trim().toLowerCase(), roomQ = query.get('room') || '', sys = query.get('sys') === '1';
      let list = S.chat.filter(m => (sys || !m.sys) && (!roomQ || m.room === roomQ) && (!q || m.text.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)));
      ok({ total: list.length, messages: list.slice(-300).reverse() }); return true;
    }
    if (sub === 'events') { const type = query.get('type') || ''; ok({ events: S.events.filter(e => !type || e.type === type).slice(-300).reverse() }); return true; }
    fail(404, '没有这个接口'); return true;
  } catch (e: any) { fail(400, e?.message || String(e)); return true; }
}

/** 管理页面（server/admin/index.html）；找不到就给一个提示页 */
export function loadAdminHtml(root: string) {
  for (const p of [`${root}/server/admin/index.html`, `${root}/admin/index.html`]) if (existsSync(p)) return readFileSync(p, 'utf8');
  return '<!doctype html><meta charset="utf-8"><title>后台</title><p>没有找到 server/admin/index.html</p>';
}
