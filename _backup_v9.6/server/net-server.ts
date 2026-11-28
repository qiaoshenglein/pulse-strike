// 联网服务器（M5b）：一个端口同时提供
//   /ws      WebSocket：房间、大厅、输入指令、快照
//   /stats   运行情况（JSON，联网自动测试读取）
//   /        游戏页面（dist/ 目录，先 npm run build；M5e 部署时用）
// 用法：node server/dist/boot.js --serve [--port 8080] [--lag 0] [--jitter 0] [--loss 0] [--god] [--test-enemies 0] [--test-ult]
//   --lag 150：人为加 150 毫秒往返延迟（收、发各一半）；--jitter 30：每条消息再随机多等 0~30 毫秒；--loss 2：丢掉 2% 的输入和快照
// 第一版限制：每台服务器同时只有一个房间（游戏代码是单例：一个 Node 进程只能跑一局）。多房间要一局一个进程，放到 M5e
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { initHeadless, frame } from './headless';
import { net, netHooks } from '../src/net/state';
import { netEvents } from '../src/net/events';
import { NET_VERSION, DEFAULT_PORT, SNAP_HZ, MAX_PLAYERS, rd, type C2S, type S2C, type LobbyInfo, type WireCmd, type WireLook, type WireActor, type WireEnemy, type WireMover } from '../src/net/proto';
import { AiEncoder } from '../src/net/aisync';
import { player, game, hooks, buffs, ult, addUlt } from '../src/game/state';
import { actors, type Actor } from '../src/game/actors';
import { RemoteActor, addRemote, clearRemotes } from '../src/heroes/control/remote';
import { mates, type Mate } from '../src/allies/mates';
import { enemies, spawnEnemy } from '../src/enemies/manager';
import { pickSpawn } from '../src/game/spawner';
import type { EnemyId } from '../src/world/mapdef';
import { movers, moverKey } from '../src/world/movers';
import { campaign, type Difficulty } from '../src/campaign/state';
import { startChapter, retryFromCheckpoint, leaveCampaign } from '../src/campaign/runner';
import { selected } from '../src/game/flow';
import { cine, skipCutscene } from '../src/campaign/cutscene';
import { dialogueBusy, skipLine } from '../src/campaign/dialogue';
import { CHAPTERS } from '../src/campaign/chapters';
import { HEROES, HERO_IDS, heroesForChapter, type HeroId } from '../src/heroes/defs';
import { makeCmd, stepPlayerCmd, type MoveCmd } from '../src/game/player';
import { makePose, type PoseState } from '../src/heroes/anim';
import { realNow } from '../src/core/simclock';
import { V3, clamp, lerp } from '../src/core/util';
import { localCtx, makeHeroCtx, serverCtxs, withCtx, curCtx, tacticalDown, tacticalUp, useUlt, type HeroCtx, type HeroBody } from '../src/heroes/abilities';
import { gearHooks, gearWire } from '../src/heroes/gear';
import { turretWire } from '../src/ultimate/turret';
import { WEAPONS, type WeaponDef } from '../src/weapons/defs';
import { rayWorld } from '../src/world/physics';
import { shootDownRocketNear } from '../src/enemies/common';
import { damageEnemy } from '../src/enemies/manager';
import { killInfo } from '../src/enemies/registry';
import { beamLink, chestOf } from '../src/game/actors';
import type { CastEv } from '../src/net/state';
import type { NetEv, WireHit, Gear } from '../src/net/proto';

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const arg = (k: string, d: string) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const PORT = Number(arg('port', String(DEFAULT_PORT))) || DEFAULT_PORT;
const LAG = Math.max(0, Number(arg('lag', '0')) || 0), JITTER = Math.max(0, Number(arg('jitter', '0')) || 0), LOSS = Math.min(50, Math.max(0, Number(arg('loss', '0')) || 0)) / 100;
// --test-enemies 6：联网测试用 —— 开局后一直保持场上有 6 个敌人（守卫 / 无人机 / 盾兵 / 迫击炮轮流），用来测敌人同步
const TEST_ENEMIES = Math.min(20, Math.max(0, Number(arg('test-enemies', '0')) || 0));
// --test-ult：联网测试用 —— 每 20 秒把所有真人的终极充满（测试机器人好放终极）
const TEST_ULT = argv.includes('--test-ult');
const ROOT = (() => { let d = dirname(fileURLToPath(import.meta.url)); for (let i = 0; i < 6; i++) { if (existsSync(join(d, 'package.json'))) return d; d = resolve(d, '..'); } return process.cwd(); })();
const STATIC = resolve(ROOT, arg('static', 'dist'));
const log = (s: string) => console.log(`[server ${new Date().toLocaleTimeString()}] ${s}`);

// ---------- 房间 ----------
interface Client {
  ws: WebSocket | null; slot: number; name: string; hero: HeroId; token: string; conn: boolean; host: boolean; unlocked: number;
  ack: number; queue: WireCmd[]; look: WireLook; pose: PoseState; actor: Actor | null; enc: AiEncoder;
  bytesOut: number; bytesIn: number; framesIn: number; dupes: number; gaps: number; dropped: number; sendAt: number; lastIn: number;
  snaps: number; lastSnapAt: number; snapGapMax: number; bufMax: number;   // 统计：发了几个快照、相邻两个最长隔多久、发送缓冲最多积压多少字节
  // ---- M5c ----
  ctx: HeroCtx | null;                       // 他的施放者（技能冷却、终极充能、屏障能量）
  bucket: number; bucketT: number;           // 命中速率限制（单位：秒的开火量）
  beam: { key: string; nid: number; t: number } | null; beamAcc: number; beamWire: [string, string, string | number] | null;
  st: { hitsIn: number; hitsOk: number; rej: Record<string, number>; kills: number; dmg: number; healed: number;
        casts: Record<string, number>; castRej: Record<string, number>; mob: Record<string, number>; hurts: number; hurtDmg: number; downs: number; lastCk: number; wasDown: boolean };
}
const newClientStats = () => ({ hitsIn: 0, hitsOk: 0, rej: {}, kills: 0, dmg: 0, healed: 0, casts: {}, castRej: {}, mob: {}, hurts: 0, hurtDmg: 0, downs: 0, lastCk: 0, wasDown: false });
interface Room { code: string; state: 'lobby' | 'game'; chapter: number; diff: Difficulty; slots: (Client | null)[]; mapEvents: string[]; emptySince: number; started: number }
let room: Room | null = null;
const clientsOf = (r: Room) => r.slots.filter((c): c is Client => !!c);
const hostOf = (r: Room) => clientsOf(r).find(c => c.host) || null;

function lobbyInfo(r: Room): LobbyInfo {
  const h = hostOf(r);
  return {
    room: r.code, state: r.state, chapter: r.chapter, diff: r.diff, maxChapter: Math.min(CHAPTERS.length, Math.max(1, h?.unlocked || 1)),
    players: clientsOf(r).map(c => ({ slot: c.slot, name: c.name, hero: c.hero, ready: true, conn: c.conn, host: c.host })),
  };
}
const broadcastLobby = () => { if (room) for (const c of clientsOf(room)) sendTo(c, { t: 'lobby', lobby: lobbyInfo(room) }); };
function broadcast(m: S2C) { if (room) for (const c of clientsOf(room)) sendTo(c, m); }

// ---------- 发送（可以人为加延迟 / 丢包） ----------
function sendTo(c: Client, m: S2C, droppable = false) {
  const ws = c.ws; if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (droppable && LOSS > 0 && Math.random() < LOSS) { c.dropped++; return; }
  const s = JSON.stringify(m); c.bytesOut += s.length;
  if (!LAG && !JITTER) { ws.send(s); return; }
  const at = Math.max(c.sendAt, Date.now() + LAG / 2 + Math.random() * JITTER); c.sendAt = at;   // 不打乱顺序（TCP 本来就不会乱序）
  setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.send(s); }, at - Date.now());
}
const recvAt = new WeakMap<WebSocket, number>();
function onRaw(ws: WebSocket, data: unknown) {
  const s = String(data);
  let m: C2S; try { m = JSON.parse(s); } catch { return; }
  const c = clientByWs(ws); if (c) c.bytesIn += s.length;
  if (m.t === 'in' && LOSS > 0 && Math.random() < LOSS) { if (c) c.dropped++; return; }
  if (!LAG && !JITTER) { handle(ws, m); return; }
  const at = Math.max(recvAt.get(ws) || 0, Date.now() + LAG / 2 + Math.random() * JITTER); recvAt.set(ws, at);
  setTimeout(() => handle(ws, m), at - Date.now());
}
const clientByWs = (ws: WebSocket) => room ? clientsOf(room).find(c => c.ws === ws) || null : null;
const err = (ws: WebSocket, msg: string, fatal = false) => { const s = JSON.stringify({ t: 'err', msg, fatal } satisfies S2C); try { ws.send(s); } catch { /* 忽略 */ } };
const newCode = () => String(1000 + Math.floor(Math.random() * 9000));
const newToken = () => randomBytes(12).toString('hex');
const isHero = (h: unknown): h is HeroId => typeof h === 'string' && HERO_IDS.includes(h as HeroId);
function freeHero(r: Room, want: HeroId | undefined, except?: Client): HeroId | null {
  const used = new Set(clientsOf(r).filter(c => c !== except).map(c => c.hero));
  if (want && !used.has(want)) return want;
  return HERO_IDS.find(h => !used.has(h) && heroesForChapter(r.chapter).includes(h)) || HERO_IDS.find(h => !used.has(h)) || null;
}

function handle(ws: WebSocket, m: C2S) {
  const c = clientByWs(ws);
  switch (m.t) {
    case 'hello': return hello(ws, m);
    case 'ping': if (c) sendTo(c, { t: 'pong', c: m.c, st: Math.round(realNow()) }); return;
  }
  if (!c || !room) return;
  switch (m.t) {
    case 'lobby': {
      if (m.hero !== undefined && isHero(m.hero) && room.state === 'lobby') { const h = freeHero(room, m.hero, c); if (h === m.hero) c.hero = h; else err(ws, `${HEROES[m.hero].name} 已经被队友选了`); }
      if (c.host && room.state === 'lobby') {
        if (typeof m.chapter === 'number' && m.chapter >= 0 && m.chapter < lobbyInfo(room).maxChapter) room.chapter = Math.floor(m.chapter);
        if (m.diff === 'easy' || m.diff === 'normal' || m.diff === 'hard') room.diff = m.diff;
      }
      broadcastLobby(); return;
    }
    case 'start': {
      if (!c.host || room.state !== 'lobby') return;
      const bad = clientsOf(room).find(x => !heroesForChapter(room!.chapter).includes(x.hero));
      if (bad) { err(ws, `${bad.name} 选的${HEROES[bad.hero].name}第 ${HEROES[bad.hero].firstChapter + 1} 章起才能用，请换一个英雄`); return; }
      startGame(); return;
    }
    case 'in': {
      c.lastIn = Date.now();
      if (room.state !== 'game') return;
      for (const f of m.f) {
        if (!Array.isArray(f) || f.length < 10) continue;
        const lastSeq = c.queue.length ? c.queue[c.queue.length - 1][0] : c.ack;
        if (f[0] <= lastSeq) { c.dupes++; continue; }             // 补发的、已经收到过的
        if (f[0] > lastSeq + 1) c.gaps += f[0] - lastSeq - 1;   // 中间有丢了、又没被补发的指令：跳过
        f[1] = Math.min(0.1, Math.max(0, Number(f[1]) || 0));
        c.queue.push(f); c.framesIn++;
      }
      if (c.queue.length > 300) c.queue.splice(0, c.queue.length - 300);
      if (m.look && typeof m.look.w === 'string') c.look = m.look;
      if (Array.isArray(m.c)) for (const ev of m.c.slice(0, 8)) applyCast(c, ev);
      if (Array.isArray(m.h)) processHits(c, m.h.slice(0, 120));
      if (Array.isArray(m.bm)) c.beam = { key: String(m.bm[0] || ''), nid: Number(m.bm[1]) || 0, t: Date.now() };
      return;
    }
    case 'leave': drop(c, true); try { ws.close(); } catch { /* 忽略 */ } return;
  }
}

function hello(ws: WebSocket, m: Extract<C2S, { t: 'hello' }>) {
  if (m.v !== NET_VERSION) { err(ws, `游戏版本和服务器不一致（客户端 ${m.v}，服务器 ${NET_VERSION}），请刷新页面`, true); return; }
  const name = String(m.name || '玩家').slice(0, 12);
  // 重连：同一个令牌回到原来的座位
  if (room && m.token) {
    const old = clientsOf(room).find(c => c.token === m.token);
    if (old) {
      if (old.ws && old.ws !== ws) { try { old.ws.close(); } catch { /* 忽略 */ } }
      old.ws = ws; old.conn = true; old.name = name; old.sendAt = 0; room.emptySince = 0;
      sendTo(old, { t: 'welcome', slot: old.slot, token: old.token, lobby: lobbyInfo(room) });
      if (room.state === 'game') { old.queue.length = 0; old.ack = 0; old.enc.clear(); sendTo(old, startMsg(room)); }
      log(`${name} 重新连上（座位 ${old.slot}）`); broadcastLobby(); return;
    }
  }
  if (m.create) {
    if (room && clientsOf(room).some(c => c.conn)) { err(ws, `这台服务器上已经有一个房间（${room.code}）。第一版每台服务器只能开一个房间，请加入它`, true); return; }
    if (room) closeRoom('新房间');
    room = { code: newCode(), state: 'lobby', chapter: 0, diff: 'normal', slots: [null, null, null, null], mapEvents: [], emptySince: 0, started: 0 };
    log(`${name} 创建了房间 ${room.code}`);
  } else {
    if (!room || room.code !== String(m.room)) { err(ws, '房间号不对（或者房间已经关了）', true); return; }
    if (room.state === 'game') { err(ws, '游戏已经开始了（中途加入在第二版做）', true); return; }
  }
  const slot = room.slots.findIndex(s => !s);
  if (slot < 0) { err(ws, `房间满了（最多 ${MAX_PLAYERS} 人）`, true); return; }
  const hero = freeHero(room, isHero(m.hero) ? m.hero : undefined);
  if (!hero) { err(ws, '没有可选的英雄了', true); return; }
  const c: Client = {
    ws, slot, name, hero, token: newToken(), conn: true, host: !clientsOf(room).length, unlocked: Math.max(1, Math.min(CHAPTERS.length, Number(m.unlocked) || 1)),
    ack: 0, queue: [], look: { w: 'rifle', ad: 0, rl: -1, sw: -1, sh: 0, act: '', at: 0, lo: 0 }, pose: makePose(), actor: null, enc: new AiEncoder(),
    bytesOut: 0, bytesIn: 0, framesIn: 0, dupes: 0, gaps: 0, dropped: 0, sendAt: 0, lastIn: 0,
    snaps: 0, lastSnapAt: 0, snapGapMax: 0, bufMax: 0,
    ctx: null, bucket: 1, bucketT: Date.now(), beam: null, beamAcc: 0, beamWire: null, st: newClientStats(),
  };
  room.slots[slot] = c; room.emptySince = 0;
  sendTo(c, { t: 'welcome', slot, token: c.token, lobby: lobbyInfo(room) });
  log(`${name} 进入房间 ${room.code}（座位 ${slot}，${HEROES[hero].name}${c.host ? '，房主' : ''}）`);
  broadcastLobby();
}
/** 断开 / 离开：大厅里直接让出座位；游戏中保留座位（他的角色原地不动，可以用同一个浏览器重连回来） */
function drop(c: Client, left: boolean) {
  if (!room) return;
  c.ws = null; c.conn = false; c.queue.length = 0;
  if (room.state === 'lobby' || (left && !c.actor)) room.slots[c.slot] = null;
  if (c.host) { c.host = false; const n = clientsOf(room).find(x => x.conn); if (n) n.host = true; else if (room.slots[c.slot]) c.host = true; }
  log(`${c.name} ${left ? '离开了' : '断线了'}`);
  if (room.state === 'game') broadcast({ t: 'feed', html: `<em style="color:#ff8a7a">${c.name}</em> ${left ? '离开了' : '断线了'}` });
  if (!clientsOf(room).some(x => x.conn)) room.emptySince = Date.now();
  broadcastLobby();
}

// ---------- 开局 / 结束 ----------
const startMsg = (r: Room): S2C => ({ t: 'start', chapter: r.chapter, diff: r.diff, players: clientsOf(r).map(c => ({ slot: c.slot, name: c.name, hero: c.hero })), mapEvents: r.mapEvents });
function startGame() {
  const r = room!; const host = hostOf(r)!;
  clearRemotes();
  selected.mode = 'campaign'; selected.chapter = r.chapter; selected.hero = host.hero; selected.force = true;
  campaign.difficulty = r.diff; campaign.unlocked = CHAPTERS.length;
  player.name = host.name;
  for (const c of clientsOf(r)) {
    c.ack = 0; c.queue.length = 0; c.enc.clear();
    c.st = newClientStats(); c.beam = null; c.beamWire = null; c.bucket = 1; c.bucketT = Date.now();
    if (c === host) { c.actor = player as unknown as Actor; continue; }
    const a = new RemoteActor(c.hero, c.slot, c.name); a.slot = c.slot; addRemote(a); c.actor = a;
  }
  netHooks.drivePlayer = drivePlayer; netHooks.mapEvent = null;
  startChapter(r.chapter);   // 里面会按房主的英雄 applyHero（房主的施放者就是 localCtx）
  // 施放者：房主 = localCtx（本机玩家的状态），其他人各一个
  serverCtxs.length = 0; localCtx.key = 'p' + host.slot; host.ctx = localCtx; serverCtxs.push(localCtx);
  for (const c of clientsOf(r)) if (c !== host && c.actor) { c.ctx = makeHeroCtx(c.actor as unknown as HeroBody, c.hero, 'p' + c.slot); serverCtxs.push(c.ctx); }
  r.mapEvents = []; netHooks.mapEvent = (name) => { r.mapEvents.push(name); broadcast({ t: 'mapev', name }); };
  r.state = 'game'; r.started = Date.now(); overT = 0;
  broadcast(startMsg(r)); broadcastLobby();
  log(`房间 ${r.code} 开始：第 ${r.chapter + 1} 章《${CHAPTERS[r.chapter].title}》，${clientsOf(r).length} 人（${clientsOf(r).map(c => `${c.name}·${HEROES[c.hero].name}`).join('、')}）`);
}
/** 这一局结束，回到大厅（章节完成 / 所有人离开） */
function endGame(reason: string) {
  const r = room; if (!r || r.state !== 'game') return;
  leaveCampaign(); game.mode = 'menu'; clearRemotes();
  netHooks.drivePlayer = null; netHooks.mapEvent = null; serverCtxs.length = 0;
  for (const c of clientsOf(r)) { c.actor = null; c.ctx = null; c.queue.length = 0; if (!c.conn) r.slots[c.slot] = null; }
  if (!hostOf(r)) { const n = clientsOf(r).find(x => x.conn); if (n) n.host = true; }
  r.state = 'lobby'; log(`房间 ${r.code} 回到大厅：${reason}`);
  broadcastLobby();
}
function closeRoom(reason: string) {
  if (!room) return;
  endGame(reason);
  for (const c of clientsOf(room)) { if (c.ws) err(c.ws, '房间已关闭：' + reason, true); }
  log(`房间 ${room.code} 关闭：${reason}`); room = null;
}

// ---------- 输入指令 ----------
const _cmd = makeCmd();
const num = (v: unknown, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
/** 指令解码（带移动修正；速度限制在合理范围内，防止坏数据把人弹飞） */
const decode = (w: WireCmd, c: MoveCmd) => {
  c.mx = clamp(num(w[2]), -1.5, 1.5); c.my = clamp(num(w[3]), -1.5, 1.5); c.jump = !!w[4]; c.yaw = num(w[5]); c.pitch = clamp(num(w[6]), -1.6, 1.6); c.use = !!w[7]; c.ads = !!w[8]; c.scoped = !!w[9]; c.fire = false;
  c.sm = clamp(num(w[10], 1), 0.3, 1.2); c.ck = Math.floor(clamp(num(w[11]), 0, 4));
  const V = 45; c.cvx = clamp(num(w[12]), -V, V); c.cvy = clamp(num(w[13]), -V, V); c.cvz = clamp(num(w[14]), -V, V); c.ng = !!w[15];
  c.ov = w.length > 16; c.ovx = clamp(num(w[16]), -V, V); c.ovy = clamp(num(w[17]), -V, V); c.ovz = clamp(num(w[18]), -V, V);
  return c;
};
const clientOf = (a: Actor) => room ? clientsOf(room).find(c => c.actor === a) || null : null;
/** 房主的指令驱动本机玩家（在 updatePlayer 里调用） */
function drivePlayer(_dt: number) {
  const c = clientOf(player as unknown as Actor);
  if (!c || !c.queue.length) { player.use = false; return; }
  for (const w of c.queue) { decode(w, _cmd); player.yaw = _cmd.yaw; player.pitch = _cmd.pitch; stepPlayerCmd(_cmd, w[1], true); (player as any).netCk = _cmd.ck; c.ack = w[0]; }
  c.queue.length = 0;
}
function lookPose(c: Client) {
  const L = c.look, P = c.pose;
  P.weapon = L.w; P.ads = L.ad; P.reload = L.rl; P.swap = L.sw; P.shot = L.sh; P.act = L.act; P.actT = L.at; P.low = L.lo;
  return P;
}
/** 每步之前：远端玩家的指令交给他们的 RemoteActor（在 updateRemotes 里逐条执行） */
function feedRemotes() {
  if (!room || game.mode !== 'play' || cine.active) return;
  for (const c of clientsOf(room)) {
    const a = c.actor; if (!(a instanceof RemoteActor) || !c.queue.length) continue;
    const look = lookPose(c);
    for (const w of c.queue) { a.netQ.push({ t: 0, dt: w[1], cmd: decode(w, makeCmd()), look }); c.ack = w[0]; }
    c.queue.length = 0;
  }
}

// ---------- M5c：技能施放、命中、光束、事件 ----------
const evq: NetEv[] = [];
const pushEv = (e: NetEv) => { if (room?.state === 'game') evq.push(e); };
/** 正在执行谁的施放事件（他扔的 EMP 手雷不用再广播给他自己） */
let castingBy = '';
const v3 = (a?: number[]) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite) ? new V3(a[0], a[1], a[2]) : undefined;
/** 服务器上的角色 ← 联网键 */
function actorByKey(key: string): Actor | null {
  if (!room || !key) return null;
  if (key[0] === 'p') return clientsOf(room).find(c => 'p' + c.slot === key)?.actor ?? null;
  if (key.startsWith('m:')) return (mates.find(m => m.active && m.hero === key.slice(2)) as unknown as Actor) ?? null;
  return null;
}
const bump = (o: Record<string, number>, k: string) => { o[k] = (o[k] || 0) + 1; };
/** 施放事件 → 哪个英雄才能放 */
const CAST_HERO: Record<string, HeroId> = { shieldOn: 'anvil', shieldOff: 'anvil', emp: 'spark', nano: 'egret', beacon: 'raven', turret: 'spark', dome: 'anvil', analyze: 'raven', res: 'egret' };
function applyCast(c: Client, ev: CastEv) {
  const ctx = c.ctx, a = c.actor;
  if (!ctx || !a || game.mode !== 'play' || typeof ev?.k !== 'string') return;
  const rej = (why: string) => { bump(c.st.castRej, `${ev.k}:${why}`); };
  if (CAST_HERO[ev.k] !== ctx.st.hero.id) return rej('英雄不对');
  const eye = new V3(a.pos.x, a.pos.y + a.eye, a.pos.z);
  const cast: NonNullable<HeroCtx['cast']> = { o: v3(ev.o), d: v3(ev.d), at: v3(ev.at), v: v3(ev.v), tgt: ev.tgt ? actorByKey(ev.tgt) : undefined };
  // 合理性：瞄准起点离他的眼睛 4 米以内；投掷点 / 落点离他不远；手雷初速不超过 40
  if (cast.o && cast.o.distanceTo(eye) > 4) cast.o = undefined;
  if (cast.at && cast.at.distanceTo(eye) > (ev.k === 'turret' ? 12 : 4)) { if (ev.k === 'emp') return rej('位置不对'); cast.at = undefined; }
  if (cast.v && cast.v.length() > 40) return rej('速度不对');
  if (ev.k === 'emp' && (!cast.at || !cast.v)) return rej('缺参数');
  ctx.cast = cast; castingBy = ctx.key;
  let ok = false;
  try {
    ok = !!withCtx(ctx, () => {
      switch (ev.k) {
        case 'shieldOff': tacticalUp(); return true;
        case 'shieldOn': case 'emp': case 'nano': case 'beacon': return tacticalDown();
        default: return useUlt();
      }
    });
  } finally { ctx.cast = null; castingBy = ''; }
  if (ok) bump(c.st.casts, ev.k); else rej(ev.k === 'shieldOn' ? '能量不足' : ['turret', 'dome', 'analyze', 'res'].includes(ev.k) ? '充能不足' : '冷却中');
}

const falloff = (def: WeaponDef, dist: number) => { if (!def.falloff) return 1; const [a, b, m] = def.falloff; return dist <= a ? 1 : dist >= b ? m : lerp(1, m, (dist - a) / (b - a)); };
const _ap = new V3(), _hd = new V3();
/** 命中报告：检查射速、射线起点、有没有穿墙、命中点是不是在敌人身上，通过了按服务器的数值结算伤害 */
function processHits(c: Client, list: WireHit[]) {
  const ctx = c.ctx, a = c.actor; if (!ctx || !a || game.mode !== 'play') return;
  const now = Date.now();
  c.bucket = Math.min(1, c.bucket + (now - c.bucketT) / 1000 * 1.6); c.bucketT = now;
  const eye = new V3(a.pos.x, a.pos.y + a.eye, a.pos.z);
  for (const h of list) {
    c.st.hitsIn++;
    const rej = (why: string) => { bump(c.st.rej, why); };
    if (!Array.isArray(h) || h.length < 12 || !h.every(x => Number.isFinite(x))) { rej('格式'); continue; }
    if (a.downed || a.spectating) { rej('倒地中'); continue; }
    const [wi, nid, fl, mulIn, dist, ch, ox, oy, oz, px, py, pz] = h;
    const def = WEAPONS[wi];
    if (!def || def.kind === 'beam' || !HEROES[c.hero].weapons.includes(def.id)) { rej('武器不对'); continue; }
    const cost = 1 / (def.rpm / 60 * (def.pellets || 1) * (def.kind === 'rail' ? 4 : 1));
    if (c.bucket < cost) { rej('射速过快'); continue; }
    const o = new V3(ox, oy, oz), p = new V3(px, py, pz);
    if (o.distanceTo(eye) > 4) { rej('起点不对'); continue; }
    _hd.copy(p).sub(o); const L = _hd.length(); if (L > 152) { rej('超出射程'); continue; }
    _hd.divideScalar(Math.max(L, 1e-4));
    if (L > 0.6 && rayWorld(o, _hd, L).t < L - 0.6) { rej('穿墙'); continue; }
    c.bucket -= cost;
    if (fl & 4) { if (withCtx(ctx, () => shootDownRocketNear(p, 2.5))) c.st.hitsOk++; else rej('火箭弹已经没了'); continue; }
    const e = enemies.find(x => x.nid === nid);
    if (!e || !e.alive) { rej('敌人已经没了'); continue; }
    e.aimPoint(_ap);
    const tol = (e.type.cullR ?? 3) + 1 + Math.hypot(e.vel.x, e.vel.z) * 0.4;
    if (p.distanceTo(_ap) > tol) { rej('没打在敌人身上'); continue; }
    const base = def.kind === 'rail' && def.rail ? lerp(def.rail.minDmg, def.rail.maxDmg, clamp(ch, 0, 1)) : def.kind === 'pellets' ? def.dmg * falloff(def, dist) : def.dmg;
    c.st.hitsOk++;
    if (fl & 2) { if (e.type.damageShield) e.type.damageShield(e, base * (def.rail ? def.rail.shieldMul : 1), p); continue; }
    const head = !!(fl & 1), mul = clamp(mulIn, 1, 3);
    let dmg = base * (head ? def.headMul : mul);
    if (!head && mul > 1) dmg *= HEROES[c.hero].passive.weakMul ?? 1;
    const hp0 = e.hp;
    withCtx(ctx, () => damageEnemy(e, dmg, head || mul > 1, p, _hd, 'player'));
    c.st.dmg += Math.max(0, hp0 - Math.max(0, e.hp));
  }
}
/** 白鹭的光束：客户端每批输入报告「现在连着谁 / 打着哪个敌人」，服务器每步结算治疗 / 伤害（超过 0.4 秒没收到报告就断开） */
function processBeams() {
  beamLink.target = null; beamLink.heal = false;
  if (!room || game.mode !== 'play') return;
  const B = WEAPONS.find(w => w.id === 'tether')!.beam!;
  for (const c of clientsOf(room)) {
    c.beamWire = null;
    const ctx = c.ctx, a = c.actor, bm = c.beam;
    if (!ctx || !a || c.hero !== 'egret' || !bm || Date.now() - bm.t > 400 || a.downed || a.spectating) continue;
    const eye = new V3(a.pos.x, a.pos.y + a.eye, a.pos.z);
    if (bm.key) {
      const t = actorByKey(bm.key);
      if (!t || t === a || !t.active || t.spectating) continue;
      if (chestOf(t, _ap).distanceTo(eye) > B.keep + 3) continue;
      beamLink.target = t; beamLink.heal = true; c.beamWire = ['p' + c.slot, 'a', bm.key];
      if (!t.downed && t.hp < t.maxHp) { const amt = Math.min(B.heal * DT, t.maxHp - t.hp); t.hp += amt; c.st.healed += amt; withCtx(ctx, () => addUlt(amt)); }
    } else if (bm.nid) {
      const e = enemies.find(x => x.nid === bm.nid && x.alive); if (!e) continue;
      e.aimPoint(_ap); if (_ap.distanceTo(eye) > B.lock + 3) continue;
      c.beamWire = ['p' + c.slot, 'e', bm.nid];
      c.beamAcc += DT;
      while (c.beamAcc >= 0.1) { c.beamAcc -= 0.1; const hp0 = e.hp; withCtx(ctx, () => damageEnemy(e, B.dmg * 0.1, false, _ap, _hd.copy(_ap).sub(eye).normalize(), 'player')); c.st.dmg += Math.max(0, hp0 - Math.max(0, e.hp)); if (!e.alive) break; }
    }
  }
}
/** 每步：盾冲 / 冲刺这些机动技能的使用次数（从指令里的「技能接管移动」看出来）、倒地次数 */
const CK_NAME = ['', 'dash', 'charge', 'grapple', 'jet'];
function trackClients() {
  if (!room) return;
  for (const c of clientsOf(room)) {
    const a = c.actor as any; if (!a) continue;
    const ck = a.netCk || 0; if (ck && !c.st.lastCk) bump(c.st.mob, CK_NAME[ck] || String(ck)); c.st.lastCk = ck;
    const dn = !!(a.downed || a.spectating); if (dn && !c.st.wasDown) c.st.downs++; c.st.wasDown = dn;
  }
}
let ultFillT = 5;
function testUlt() {
  ultFillT -= DT; if (ultFillT > 0) return;
  ultFillT = 20;
  for (const x of serverCtxs) x.ult.charge = x.ult.cost;
}

// ---------- 快照 ----------
function actorKey(a: Actor): string {
  if (a === (player as unknown as Actor)) { const c = clientOf(a); return c ? 'p' + c.slot : ''; }
  if (a instanceof RemoteActor) return 'p' + a.slot;
  if (a.kind === 'ai') return 'm:' + a.hero;
  return '';
}
function actorWire(a: Actor, key: string): WireActor {
  const flags = (a.onGround ? 1 : 0) | (a.downed ? 2 : 0) | (a.spectating ? 4 : 0);
  if (a.kind === 'ai') {
    const P = (a as unknown as Mate).av.pose;
    return [key, rd(a.pos.x), rd(a.pos.y), rd(a.pos.z), rd(a.vel.x), rd(a.vel.y), rd(a.vel.z), rd(P.yaw, 1000), rd(P.pitch, 1000), flags | 1, Math.round(a.hp), Math.round(a.maxHp), P.weapon, rd(P.ads), rd(P.reload), rd(P.swap), P.shot, P.act, rd(P.actT), rd(P.low), Math.round(a.tempArmor ?? 0)];
  }
  const c = clientOf(a), L = a instanceof RemoteActor ? null : c?.look;
  const look = a instanceof RemoteActor ? { w: a.look.weapon, ad: a.look.ads, rl: a.look.reload, sw: a.look.swap, sh: a.look.shot, act: a.look.act, at: a.look.actT, lo: a.look.low } : (L || { w: 'rifle', ad: 0, rl: -1, sw: -1, sh: 0, act: '', at: 0, lo: 0 });
  const pitch = (a as any).pitch ?? 0;
  // 本机玩家的位置要精确到毫米（客户端拿它比对预测结果）
  return [key, rd(a.pos.x, 1000), rd(a.pos.y, 1000), rd(a.pos.z, 1000), rd(a.vel.x, 1000), rd(a.vel.y, 1000), rd(a.vel.z, 1000), rd(a.yaw, 1e4), rd(pitch, 1e4), flags, Math.round(a.hp), Math.round(a.maxHp), look.w, rd(look.ad), rd(look.rl), rd(look.sw), look.sh, look.act, rd(look.at), rd(look.lo), Math.round(a.tempArmor ?? 0)];
}
let snapN = 0;
function sendSnaps() {
  const r = room; if (!r || r.state !== 'game') return;
  const st = Math.round(realNow());
  const A: WireActor[] = [];
  for (const a of actors) { if (!a.active) continue; const k = actorKey(a); if (k) A.push(actorWire(a, k)); }
  const live = enemies.filter(e => e.alive);
  const pnow = performance.now();
  const base: WireEnemy[] = live.map(e => [e.nid, e.type.id, rd(e.pos.x), rd(e.pos.y), rd(e.pos.z), rd(e.yaw, 1000), rd(e.vel.x), rd(e.vel.z), Math.round(e.hp), Math.round(e.maxHp), rd(e.stunT), e.hidden ? 1 : 0, 0, e.markedUntil > pnow ? rd((e.markedUntil - pnow) / 1000, 10) : 0]);
  // 技能物件（屏障、穹顶、信标、纳米无人机、炮台、光束、解析加成）：所有人共用一份
  const G = gearWire(actorKey) as Gear;
  const tw = turretWire(); if (tw) G.tur = tw;
  const bw = clientsOf(r).find(c => c.beamWire)?.beamWire; if (bw) G.beam = bw;
  if (buffs.weakUntil > pnow) G.wk = rd((buffs.weakUntil - pnow) / 1000, 10);
  const M: WireMover[] = movers.map(m => [moverKey(m), rd(m.pos.x, 1000), rd(m.pos.y, 1000), rd(m.pos.z, 1000), m.at]);
  const numeric = snapN++ % 4 === 0, alive = new Set(live.map(e => e.nid));
  for (const c of clientsOf(r)) {
    if (!c.conn) continue;
    if (numeric) c.enc.retain(alive);
    const E = base.map((b, i) => { const x = b.slice() as WireEnemy; const nid = live[i].nid; x[12] = c.enc.diff(nid, live[i].ai, actorKey, numeric, (snapN + nid) % 20 === 0); return x; });
    const x = c.ctx, me = x ? { u: Math.round(x.ult.charge), en: Math.round(x.st.energy), br: rd(x.st.brokenT), ut: rd(x.st.ultT) } : undefined;
    sendTo(c, { t: 'snap', st, ack: c.ack, a: A, e: E, m: M, mode: game.mode, me, g: G }, true);
    const nowMs = realNow(); c.snaps++; if (c.lastSnapAt) c.snapGapMax = Math.max(c.snapGapMax, nowMs - c.lastSnapAt); c.lastSnapAt = nowMs;
    if (c.ws) c.bufMax = Math.max(c.bufMax, c.ws.bufferedAmount);
  }
}

// ---------- 主循环：固定 30Hz ----------
const DT = 1 / 30;
const tickMs: number[] = [];
let overT = 0;
function tick() {
  const r = room; if (!r || r.state !== 'game') return;
  if (cine.active) skipCutscene();        // M5b：过场和台词直接跳过（M5d 同步给客户端）
  if (dialogueBusy()) skipLine();
  feedRemotes();
  processBeams();   // 光束连着谁：要在模拟之前设好（扶人、AI 队友读它）
  if (TEST_ULT && game.mode === 'play') testUlt();
  const t0 = realNow();
  try { frame(DT); } catch (e) { log('模拟出错：' + String((e as Error)?.stack || e).split('\n').slice(0, 3).join(' ← ')); }
  const ms = realNow() - t0; tickMs.push(ms); if (tickMs.length > 9000) tickMs.splice(0, 3000);
  if (TEST_ENEMIES && game.mode === 'play') testSpawns();
  trackClients();
  // 消息（存档、队友加入、穹顶展开…）转给客户端；击杀信息走击杀事件，炮台部署客户端自己会显示
  for (const ev of netEvents.drain()) if (ev.type === 'feed' && typeof ev.a === 'string' && !/击毁|暴击|▸|部署/.test(ev.a)) broadcast({ t: 'feed', html: ev.a });
  if (game.mode === 'over') {
    overT += DT;
    const failed = document.getElementById('overSub')?.textContent === 'MISSION FAILED';
    if (overT === DT && failed) { pushEv({ k: 'fail' }); wipes++; }
    if (overT > 3) { overT = 0; if (failed) { pushEv({ k: 'retry' }); retryFromCheckpoint(); } else { broadcast({ t: 'feed', html: '<em style="color:#9dff6a">✔ 章节完成</em>' }); endGame('章节完成'); } }
  } else overT = 0;
  if (evq.length) broadcast({ t: 'ev', l: evq.splice(0) });   // 事件可靠发送（不参与模拟丢包）
}
let wipes = 0;
// Windows 上计时器精度大约 15.6ms：按「到点了没有」来判断会把每秒 20 次快照拖成 10 次左右。
// 所以模拟和快照各用一个累加器：每次醒来把经过的时间加上去，够一份就跑一份，平均下来正好是 30Hz / 20Hz
let acc = 0, snapAcc = 0, last = realNow();
const SNAP_MS = 1000 / SNAP_HZ;
/** 主循环统计：两次醒来的间隔（被别的程序抢走 CPU 时会变长）、因为醒得太晚而跳过的快照 */
const wake = { gaps: [] as number[], late: 0, skipped: 0 };
function loop() {
  const now = realNow(), gap = now - last, el = Math.min(250, gap); last = now;
  wake.gaps.push(gap); if (wake.gaps.length > 20000) wake.gaps.splice(0, 5000); if (gap > 100) wake.late++;
  acc += el / 1000; snapAcc += el;
  let n = 0;
  while (acc >= DT && n < 4) { tick(); acc -= DT; n++; }
  if (n >= 4) acc = 0;   // 跟不上：丢掉积压，不追
  if (snapAcc >= SNAP_MS) { snapAcc -= SNAP_MS; if (snapAcc > SNAP_MS) { if (room?.state === 'game') wake.skipped += Math.floor(snapAcc / SNAP_MS); snapAcc = 0; } if (room?.state === 'game') sendSnaps(); }
  // 房间里没人连着超过 60 秒：关掉
  if (room && room.emptySince && Date.now() - room.emptySince > 60000) closeRoom('所有人都离开了');
  setTimeout(loop, Math.max(1, Math.min((DT - acc) * 1000, SNAP_MS - snapAcc) - 1));
}
// 联网测试：保持场上有 TEST_ENEMIES 个敌人
const TEST_MIX: EnemyId[] = ['guard', 'drone', 'guard', 'shield', 'guard', 'mortar'];
let testT = 3, testN = 0;
function testSpawns() {
  testT -= DT; if (testT > 0) return;
  testT = 1.5;
  if (enemies.filter(e => e.alive).length >= TEST_ENEMIES) return;
  const id = TEST_MIX[testN++ % TEST_MIX.length];
  spawnEnemy(id, pickSpawn(id));
}

// ---------- HTTP：静态页面 + 运行情况 ----------
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json' };
function pct(a: number[], p: number) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 100) / 100; }
function stats() {
  const r = room;
  return {
    uptime: Math.round(process.uptime()), node: process.version, lag: LAG, jitter: JITTER, loss: LOSS * 100, god: net.god,
    tick: { n: tickMs.length, p50: pct(tickMs, 0.5), p95: pct(tickMs, 0.95), p99: pct(tickMs, 0.99), max: pct(tickMs, 1) },
    wake: { p50: pct(wake.gaps, 0.5), p95: pct(wake.gaps, 0.95), max: pct(wake.gaps, 1), late: wake.late, skippedSnaps: wake.skipped },
    rssMB: Math.round(process.memoryUsage().rss / 1048576), mode: game.mode, enemies: enemies.filter(e => e.alive).length, actors: actors.filter(a => a.active).length,
    enemyList: enemies.filter(e => e.alive).map(e => [e.nid, e.type.id, rd(e.pos.x), rd(e.pos.z), String(e.ai.state ?? e.ai.st ?? '')]),
    testEnemies: TEST_ENEMIES, testUlt: TEST_ULT, wipes, kills: game.kills,
    room: r ? { code: r.code, state: r.state, chapter: r.chapter + 1, diff: r.diff, secs: r.started ? Math.round((Date.now() - r.started) / 1000) : 0 } : null,
    clients: r ? clientsOf(r).map(c => ({ slot: c.slot, name: c.name, hero: c.hero, conn: c.conn, host: c.host, ack: c.ack, queue: c.queue.length, framesIn: c.framesIn, dupes: c.dupes, gaps: c.gaps, dropped: c.dropped, m5c: { ...c.st, lastCk: undefined, wasDown: undefined, healed: Math.round(c.st.healed), dmg: Math.round(c.st.dmg), hurtDmg: Math.round(c.st.hurtDmg), ult: c.ctx ? Math.round(c.ctx.ult.charge) : 0 }, snaps: c.snaps, snapGapMax: Math.round(c.snapGapMax), bufMaxKB: Math.round(c.bufMax / 1024), kbOut: Math.round(c.bytesOut / 1024), kbIn: Math.round(c.bytesIn / 1024), pos: c.actor ? [rd(c.actor.pos.x), rd(c.actor.pos.y), rd(c.actor.pos.z)] : null })) : [],
  };
}
function serveHttp(req: IncomingMessage, res: ServerResponse) {
  const url = (req.url || '/').split('?')[0];
  if (url === '/stats/reset') { // 联网自动测试：开始正式计时，清掉开局阶段的统计
    tickMs.length = 0; wake.gaps.length = 0; wake.late = 0; wake.skipped = 0;
    wipes = 0;
    if (room) for (const c of clientsOf(room)) { const lc = c.st.lastCk, wd = c.st.wasDown; c.st = newClientStats(); c.st.lastCk = lc; c.st.wasDown = wd; c.snaps = 0; c.lastSnapAt = 0; c.snapGapMax = 0; c.bufMax = 0; c.bytesOut = 0; c.bytesIn = 0; c.framesIn = 0; c.dupes = 0; c.gaps = 0; c.dropped = 0; }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return;
  }
  if (url === '/stats') { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(stats())); return; }
  if (!existsSync(join(STATIC, 'index.html'))) { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end(`脉冲突击联网服务器在运行（端口 ${PORT}）。\n还没有游戏页面：先在项目目录运行 npm run build（生成 dist/），或者用 npm run dev 打开游戏，在「联机」页填 ws://这台机器的地址:${PORT}/ws`); return; }
  let f = normalize(join(STATIC, decodeURIComponent(url === '/' ? '/index.html' : url)));
  if (!f.startsWith(STATIC)) { res.writeHead(403); res.end(); return; }
  if (!existsSync(f) || statSync(f).isDirectory()) f = join(STATIC, 'index.html');
  res.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
}

// ---------- 启动 ----------
export function startServer() {
  net.role = 'server'; net.god = argv.includes('--god');
  netEvents.on = true;
  localCtx.local = false;   // 服务器上没有「本机玩家」：房主的施放者也按指令和施放事件走
  const t0 = realNow();
  initHeadless();
  // ---- M5c 接线 ----
  netHooks.onHurt = (a, dmg, from) => { const k = actorKey(a); if (!k || k[0] !== 'p') return; pushEv({ k: 'hurt', key: k, dmg: Math.round(dmg), fx: rd(from.x), fz: rd(from.z) }); const c = clientOf(a); if (c) { c.st.hurts++; c.st.hurtDmg += dmg; } };
  gearHooks.onThrow = (from, vel, fuse) => pushEv({ k: 'nade', from: [rd(from.x, 1000), rd(from.y, 1000), rd(from.z, 1000)], v: [rd(vel.x, 1000), rd(vel.y, 1000), rd(vel.z, 1000)], fuse, by: castingBy });
  gearHooks.onResurrect = (at, r) => pushEv({ k: 'res', at: [rd(at.x), rd(at.y), rd(at.z)], r });
  const killed = hooks.onEnemyKilled;
  hooks.onEnemyKilled = (name, crit, source) => {
    killed(name, crit, source);
    const by = source === 'player' ? curCtx().key : source;
    pushEv({ k: 'kill', nid: killInfo.nid, by, crit, name });
    if (source === 'player' && room) { const c = clientsOf(room).find(x => 'p' + x.slot === by); if (c) c.st.kills++; }
  };
  log(`游戏规则加载完成（${Math.round(realNow() - t0)}ms）`);
  const http = createServer(serveHttp);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  http.on('upgrade', (req, sock, head) => {
    if ((req.url || '').split('?')[0] !== '/ws') { sock.destroy(); return; }
    wss.handleUpgrade(req, sock, head, (ws) => {
      ws.on('message', (d) => onRaw(ws, d));
      ws.on('close', () => { const c = clientByWs(ws); if (c) drop(c, false); });
      ws.on('error', () => { /* 之后会收到 close */ });
    });
  });
  http.on('error', (e: any) => { log(e?.code === 'EADDRINUSE' ? `端口 ${PORT} 被占用了：关掉别的服务器，或者用 --port 换一个` : '服务器出错：' + e); process.exit(1); });
  http.listen(PORT, () => {
    log(`联网服务器已启动：ws://localhost:${PORT}/ws（运行情况：http://localhost:${PORT}/stats）`);
    if (LAG || JITTER || LOSS) log(`模拟网络：往返延迟 ${LAG}ms，抖动 ${JITTER}ms，丢包 ${LOSS * 100}%`);
    log(net.god ? '测试：真人无敌（--god）' : '真人会受伤、倒地（--god 打开无敌）');
    if (TEST_ULT) log('联网测试：每 20 秒把所有真人的终极充满');
    if (TEST_ENEMIES) log(`联网测试：开局后保持场上有 ${TEST_ENEMIES} 个敌人`);
    if (existsSync(join(STATIC, 'index.html'))) log(`游戏页面：http://localhost:${PORT}/`);
  });
  loop();
}
