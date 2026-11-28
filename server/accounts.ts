// 玩家账号与服务器设置（v9.9）：存在 data/ 目录下的 JSON 文件里（不用另装数据库）
//   data/accounts.json  账号、登录令牌
//   data/config.json    管理员密码（只存加盐的哈希）、服务器设置（房间上限、游客能不能联机、能不能注册、维护模式、公告）
//   data/events.log     操作记录（注册、登录、封禁、踢人、房间开关…），一行一条 JSON，超过 5MB 换新文件
// 密码用 scrypt 加盐哈希，不存原文；写文件先写临时文件再改名（写到一半断电也不会坏）
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface Ban { reason: string; until: number; by: string; at: number }   // until = 0：永久
export interface Stats { cleared: number[]; wins: number; kills: number; playSecs: number; onlineGames: number; soloWins: number; best: Record<string, number> }
export interface Account {
  id: string; name: string; key: string;            // key = 名字的小写（查重用）
  salt: string; hash: string;
  created: number; lastLogin: number; lastIp: string; logins: number;
  banned: Ban | null;
  mute?: { until: number; reason: string; at: number } | null;   // 禁言（v9.10）
  progress: { unlocked: number; difficulty: string; updated: number } | null;
  stats: Stats;
}
export interface Config {
  adminSalt: string; adminHash: string;
  maxRooms: number; allowGuestsOnline: boolean; allowRegister: boolean; maintenance: boolean; notice: string;
  chatOn: boolean; chatFilter: string[];   // 聊天开关、屏蔽词（v9.10）
}
export interface EventRec { t: number; type: string; text: string; ip?: string }

const newStats = (): Stats => ({ cleared: [], wins: 0, kills: 0, playSecs: 0, onlineGames: 0, soloWins: 0, best: {} });
const hashPass = (pass: string, salt: string) => new Promise<string>((res, rej) => scrypt(pass, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => e ? rej(e) : res(k.toString('hex'))));
async function checkPass(pass: string, salt: string, hash: string) {
  const h = Buffer.from(await hashPass(pass, salt), 'hex'), w = Buffer.from(hash, 'hex');
  return h.length === w.length && timingSafeEqual(h, w);
}
export const NAME_RE = /^[\p{L}\p{N}_\-·]{2,12}$/u;
const SESSION_DAYS = 30;

export class Store {
  dir: string;
  accounts = new Map<string, Account>();       // id → 账号
  byKey = new Map<string, string>();           // 名字小写 → id
  sessions = new Map<string, { id: string; exp: number }>();
  config: Config;
  events: EventRec[] = [];
  private saveT: ReturnType<typeof setTimeout> | null = null;
  generatedAdminPass = '';                     // 第一次启动时随机生成的管理员密码（只在日志里显示一次）

  constructor(dir: string, opts: { adminPass?: string; maxRooms: number }) {
    this.dir = dir; mkdirSync(dir, { recursive: true });
    const cfg = this.read<Partial<Config>>('config.json', {});
    this.config = {
      adminSalt: cfg.adminSalt || '', adminHash: cfg.adminHash || '',
      maxRooms: cfg.maxRooms ?? opts.maxRooms, allowGuestsOnline: cfg.allowGuestsOnline ?? true, allowRegister: cfg.allowRegister ?? true,
      maintenance: cfg.maintenance ?? false, notice: cfg.notice ?? '',
      chatOn: cfg.chatOn ?? true, chatFilter: Array.isArray(cfg.chatFilter) ? cfg.chatFilter : [],
    };
    const data = this.read<{ accounts?: Account[]; sessions?: [string, { id: string; exp: number }][] }>('accounts.json', {});
    for (const a of data.accounts || []) { a.stats = { ...newStats(), ...a.stats }; this.accounts.set(a.id, a); this.byKey.set(a.key, a.id); }
    const now = Date.now();
    for (const [t, s] of data.sessions || []) if (s.exp > now && this.accounts.has(s.id)) this.sessions.set(t, s);
    // 最近的操作记录（读 events.log 的最后 500 行）
    try { const lines = readFileSync(join(dir, 'events.log'), 'utf8').trim().split('\n').slice(-500); for (const l of lines) { try { this.events.push(JSON.parse(l)); } catch { /* 坏行 */ } } } catch { /* 还没有 */ }
    try { const lines = readFileSync(join(dir, 'chat.log'), 'utf8').trim().split('\n').slice(-1000); for (const l of lines) { try { this.chat.push(JSON.parse(l)); } catch { /* 坏行 */ } } } catch { /* 还没有 */ }
    this.adminInit(opts.adminPass);
  }
  private read<T>(file: string, def: T): T { try { return JSON.parse(readFileSync(join(this.dir, file), 'utf8')); } catch { return def; } }
  private write(file: string, data: unknown) {
    const p = join(this.dir, file), tmp = p + '.tmp';
    writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8'); renameSync(tmp, p);
  }
  /** 账号和令牌：1 秒内的多次修改合成一次写盘 */
  save() { if (this.saveT) return; this.saveT = setTimeout(() => { this.saveT = null; this.flush(); }, 1000); }
  flush() {
    try { this.write('accounts.json', { accounts: [...this.accounts.values()], sessions: [...this.sessions] }); }
    catch (e) { console.error('[账号] 写入 accounts.json 失败', e); }
  }
  saveConfig() { try { this.write('config.json', this.config); } catch (e) { console.error('[账号] 写入 config.json 失败', e); } }

  // ---------- 操作记录 ----------
  ev(type: string, text: string, ip?: string) {
    const r: EventRec = { t: Date.now(), type, text, ip };
    this.events.push(r); if (this.events.length > 500) this.events.splice(0, this.events.length - 500);
    try {
      const p = join(this.dir, 'events.log');
      if (existsSync(p) && statSync(p).size > 5 * 1048576) renameSync(p, join(this.dir, `events-${new Date().toISOString().slice(0, 10)}.log`));
      appendFileSync(p, JSON.stringify(r) + '\n', 'utf8');
    } catch { /* 写不了日志不影响游戏 */ }
  }

  // ---------- 聊天记录（v9.10）：内存里最近 1000 条，同时追加写 data/chat.log ----------
  chat: { t: number; room: string; name: string; acctId: string; guest: boolean; text: string; sys?: boolean; slot: number }[] = [];
  chatLog(m: { t: number; room: string; name: string; acctId: string; guest: boolean; text: string; sys?: boolean; slot: number }) {
    this.chat.push(m); if (this.chat.length > 1000) this.chat.splice(0, this.chat.length - 1000);
    if (m.sys) return;
    try {
      const p = join(this.dir, 'chat.log');
      if (existsSync(p) && statSync(p).size > 10 * 1048576) renameSync(p, join(this.dir, `chat-${new Date().toISOString().slice(0, 10)}.log`));
      appendFileSync(p, JSON.stringify(m) + '\n', 'utf8');
    } catch { /* 写不了不影响游戏 */ }
  }

  // ---------- 管理员 ----------
  private adminInit(pass?: string) {
    if (pass) { this.setAdminPass(pass); return; }   // 命令行 / 环境变量给了密码：每次启动都以它为准
    if (this.config.adminHash) return;
    this.generatedAdminPass = randomBytes(6).toString('base64url');
    this.setAdminPass(this.generatedAdminPass);
  }
  async setAdminPass(pass: string) {
    this.config.adminSalt = randomBytes(16).toString('hex');
    this.config.adminHash = await hashPass(pass, this.config.adminSalt);
    this.saveConfig();
  }
  checkAdmin(pass: string) { return this.config.adminHash ? checkPass(pass, this.config.adminSalt, this.config.adminHash) : Promise.resolve(false); }

  // ---------- 账号 ----------
  findByName(name: string) { const id = this.byKey.get(name.trim().toLowerCase()); return id ? this.accounts.get(id) ?? null : null; }
  isBanned(a: Account) {
    if (!a.banned) return false;
    if (a.banned.until && a.banned.until < Date.now()) { a.banned = null; this.save(); return false; }   // 到期自动解封
    return true;
  }
  /** 还在禁言期吗（到期自动解除） */
  muted(a: Account) { if (!a.mute) return false; if (a.mute.until < Date.now()) { a.mute = null; this.save(); return false; } return true; }
  banText(a: Account) { const b = a.banned!; return `账号已被封禁：${b.reason || '违反规则'}${b.until ? `（到 ${new Date(b.until).toLocaleString('zh-CN', { hour12: false })}）` : '（永久）'}`; }
  async register(name: string, pass: string, ip: string): Promise<Account | string> {
    name = name.trim();
    if (!this.config.allowRegister) return '服务器暂时关闭了注册';
    if (!NAME_RE.test(name)) return '账号名 2–12 个字：中文、字母、数字、下划线';
    if (/游客|管理员|admin/i.test(name)) return '这个名字不能用';
    if (typeof pass !== 'string' || pass.length < 6 || pass.length > 64) return '密码 6–64 位';
    if (this.findByName(name)) return '这个账号名已经被注册了';
    const salt = randomBytes(16).toString('hex');
    const a: Account = {
      id: randomBytes(8).toString('hex'), name, key: name.toLowerCase(), salt, hash: await hashPass(pass, salt),
      created: Date.now(), lastLogin: Date.now(), lastIp: ip, logins: 1, banned: null, progress: null, stats: newStats(),
    };
    if (this.findByName(name)) return '这个账号名已经被注册了';   // 哈希期间别人抢先注册了同名
    this.accounts.set(a.id, a); this.byKey.set(a.key, a.id); this.save();
    this.ev('register', `注册账号 ${name}`, ip);
    return a;
  }
  async login(name: string, pass: string, ip: string): Promise<Account | string> {
    const a = this.findByName(String(name || ''));
    if (!a || typeof pass !== 'string' || !(await checkPass(pass, a.salt, a.hash))) { this.ev('loginFail', `登录失败：${String(name).slice(0, 20)}`, ip); return '账号名或密码不对'; }
    if (this.isBanned(a)) return this.banText(a);
    a.lastLogin = Date.now(); a.lastIp = ip; a.logins++; this.save();
    this.ev('login', `${a.name} 登录`, ip);
    return a;
  }
  newSession(a: Account) {
    const t = randomBytes(24).toString('base64url');
    this.sessions.set(t, { id: a.id, exp: Date.now() + SESSION_DAYS * 86400000 }); this.save();
    return t;
  }
  /** 令牌 → 账号（过期 / 账号没了返回 null；封禁的账号也返回，由调用方判断） */
  bySession(token: string | null | undefined): Account | null {
    if (!token) return null;
    const s = this.sessions.get(token); if (!s) return null;
    if (s.exp < Date.now()) { this.sessions.delete(token); this.save(); return null; }
    return this.accounts.get(s.id) ?? null;
  }
  endSession(token: string) { if (this.sessions.delete(token)) this.save(); }
  endAllSessions(id: string) { for (const [t, s] of this.sessions) if (s.id === id) this.sessions.delete(t); this.save(); }
  async resetPassword(a: Account) {
    const pass = randomBytes(5).toString('base64url');
    a.salt = randomBytes(16).toString('hex'); a.hash = await hashPass(pass, a.salt);
    this.endAllSessions(a.id); this.save();
    return pass;
  }
  remove(a: Account) { this.accounts.delete(a.id); this.byKey.delete(a.key); this.endAllSessions(a.id); this.save(); }

  // ---------- 战绩 ----------
  /** 打通一章：online = 联机（房间进程报来的，可信）；单机的是客户端报的 */
  addResult(a: Account, r: { chapter: number; secs: number; kills: number; online: boolean }) {
    const s = a.stats, ch = Math.floor(r.chapter);
    if (!(ch >= 0 && ch < 20)) return;
    const secs = Math.max(0, Math.min(4 * 3600, Math.round(r.secs || 0))), kills = Math.max(0, Math.min(5000, Math.round(r.kills || 0)));
    if (!s.cleared.includes(ch)) s.cleared.push(ch);
    s.wins++; s.kills += kills; s.playSecs += secs;
    if (r.online) s.onlineGames++; else s.soloWins++;
    if (secs > 0 && (!s.best[ch] || secs < s.best[ch])) s.best[ch] = secs;
    // 进度：打通第 ch 章 → 解锁到第 ch+2 章（和游戏里一样）
    const p = a.progress || { unlocked: 1, difficulty: 'normal', updated: 0 };
    p.unlocked = Math.max(p.unlocked, Math.min(5, ch + 2)); p.updated = Date.now(); a.progress = p;
    this.save();
  }
  /** 联机中途离开 / 掉线：只加游戏时长 */
  addPlay(a: Account, secs: number) { a.stats.playSecs += Math.max(0, Math.min(4 * 3600, Math.round(secs))); this.save(); }

  /** 给玩家自己看的资料（不含密码哈希） */
  publicMe(a: Account) { return { id: a.id, name: a.name, created: a.created, stats: a.stats, progress: a.progress }; }
  /** 后台用的资料 */
  adminView(a: Account, online: string | null) {
    return { id: a.id, name: a.name, created: a.created, lastLogin: a.lastLogin, lastIp: a.lastIp, logins: a.logins, banned: this.isBanned(a) ? a.banned : null, mute: this.muted(a) ? a.mute : null,
      progress: a.progress, stats: { ...a.stats, cleared: [...new Set(a.stats.cleared)].sort() }, online };
  }
}
