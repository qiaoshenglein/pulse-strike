// 联网服务器（M5b）：一个端口同时提供
//   /ws      WebSocket：房间、大厅、输入指令、快照
//   /stats   运行情况（JSON，联网自动测试读取）
//   /        游戏页面（dist/ 目录，先 npm run build；M5e 部署时用）
// 用法：node server/dist/boot.js --serve [--port 8080] [--lag 0] [--jitter 0] [--loss 0] [--god] [--test-enemies 0] [--test-ult]
//   --lag 150：人为加 150 毫秒往返延迟（收、发各一半）；--jitter 30：每条消息再随机多等 0~30 毫秒；--loss 2：丢掉 2% 的输入和快照
// M5e：多房间 —— 这个文件是「一个房间」的游戏进程。平时由网关（server/gateway.ts，--serve）为每个房间启动一个（--room-child），
//   网关把这个房间的玩家连接（WebSocket 的底层 TCP 连接）直接交给本进程，消息不经过网关转发。--single：老的单房间模式（自己开端口，调试用）
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { initHeadless, frame } from './headless';
import { net, netHooks } from '../src/net/state';
import { netEvents } from '../src/net/events';
import { NET_VERSION, DEFAULT_PORT, SNAP_HZ, MAX_CAMPAIGN_PLAYERS, MAX_PVP_PLAYERS, PVP_TEAM_SIZE, pvpTeamOf, rd, type C2S, type S2C, type LobbyInfo, type WireCmd, type WireLook, type WireActor, type WireEnemy, type WireMover } from '../src/net/proto';
import { AiEncoder } from '../src/net/aisync';
import { player, game, hooks, buffs, ult, addUlt } from '../src/game/state';
import { actors, type Actor } from '../src/game/actors';
import { RemoteActor, addRemote, clearRemotes, dropRemote } from '../src/heroes/control/remote';
import { mates, spawnMate, type Mate, type MateId } from '../src/allies/mates';
import { enemies, spawnEnemy, resetEnemies } from '../src/enemies/manager';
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
import { localCtx, makeHeroCtx, serverCtxs, withCtx, curCtx, tacticalDown, tacticalUp, useUlt, applyHero, type HeroCtx, type HeroBody } from '../src/heroes/abilities';
import { gearHooks, gearWire } from '../src/heroes/gear';
import { turretWire, resetTurret } from '../src/ultimate/turret';
import { WEAPONS, type WeaponDef } from '../src/weapons/defs';
import { resetWeapons } from '../src/weapons/system';
import { resetVm } from '../src/weapons/vmstate';
import { resetPickups } from '../src/game/pickups';
import { resetMovers } from '../src/world/movers';
import { loadMap } from '../src/game/maploader';
import { ARENA_TEAM_SPAWNS } from '../src/world/maps/arena';
import { pvpStart, pvpEnd, updatePvp, pvpRecordHit, pvpHooks, pvpActors, pvpState } from '../src/pvp/mode';
import { rayWorld } from '../src/world/physics';
import { shootDownRocketNear, resetOrbs } from '../src/enemies/common';
import { damageEnemy } from '../src/enemies/manager';
import { killInfo } from '../src/enemies/registry';
import { beamLink, chestOf, hitsCapsule } from '../src/game/actors';
import type { CastEv } from '../src/net/state';
import type { NetEv, WireHit, Gear, ChatMsg } from '../src/net/proto';
import { CHAT_MAX } from '../src/net/proto';
import { campaignWire, runnerState as R, objInfo } from '../src/campaign/runner';
import { dialogueNet } from '../src/campaign/dialogue';
import { cineNet } from '../src/campaign/cutscene';
import { stopSpawns } from '../src/game/spawner';
import { bodies } from '../src/game/actors';

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const arg = (k: string, d: string) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const PORT = Number(arg('port', String(DEFAULT_PORT))) || DEFAULT_PORT;
const LAG = Math.max(0, Number(arg('lag', '0')) || 0), JITTER = Math.max(0, Number(arg('jitter', '0')) || 0), LOSS = Math.min(50, Math.max(0, Number(arg('loss', '0')) || 0)) / 100;
// --test-enemies 6：联网测试用 —— 开局后一直保持场上有 6 个敌人（守卫 / 无人机 / 盾兵 / 迫击炮轮流），用来测敌人同步
const TEST_ENEMIES = Math.min(20, Math.max(0, Number(arg('test-enemies', '0')) || 0));
// --test-ult：联网测试用 —— 每 20 秒把所有真人的终极充满（测试机器人好放终极）
const TEST_ULT = argv.includes('--test-ult');
// --test-chapters 1,2,3,4,5：联网战役测试 —— 打完一章自动开下一章（按这个列表），打完最后一章回大厅；同一步卡住 240 秒时协助（传送到目标 / 清掉敌人）
const TEST_CHAPTERS = arg('test-chapters', '').split(',').map(Number).filter(n => n >= 1 && n <= CHAPTERS.length).map(n => n - 1);
const TEST_ASSIST = TEST_CHAPTERS.length > 0 || argv.includes('--test-assist');
const STEP_TIMEOUT = Number(arg('step-timeout', '240')) || 240;
// --test-down 75：联网测试 —— 每 75 秒把一个站着的真人直接打倒（测倒地 / 扶起 / 观战；困难难度会直接观战）
const TEST_DOWN = Math.max(0, Number(arg('test-down', '0')) || 0);
const ROOT = (() => { let d = dirname(fileURLToPath(import.meta.url)); for (let i = 0; i < 6; i++) { if (existsSync(join(d, 'package.json'))) return d; d = resolve(d, '..'); } return process.cwd(); })();
const STATIC = resolve(ROOT, arg('static', 'dist'));
/** 房间进程：网关分配的房间号（--room-child 模式下由网关通过进程消息告诉我们） */
const CHILD = argv.includes('--room-child');
let ROOM_CODE = '';
const log = (s: string) => console.log(`[${CHILD ? `房间 ${ROOM_CODE || '----'}` : 'server'} ${new Date().toLocaleTimeString()}] ${s}`);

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
        casts: Record<string, number>; castRej: Record<string, number>; mob: Record<string, number>; hurts: number; hurtDmg: number; downs: number; lastCk: number; wasDown: boolean;
        revived: number; spectated: number; forced: number; phase: number; takeovers: number; restores: number };
  // ---- M5e：掉线 ----
  dropAt: number;                 // 什么时候断的线（0 = 连着）
  ai: Mate | null;                // 掉线期间接管他英雄的 AI 队友
  pendingRestore: boolean;        // 重连了，等他把地图建好再交还控制权
  wire0: [number, number];        // 统计清零时网线上的字节数（换了连接就从 0 算）
  // ---- v9.9：账号 ----
  acct: { id: string; name: string } | null;   // 登录的账号（null = 游客）
  ip: string; rtt: number;
  chT0: number; kills0: number;   // 这一章（或者他这次连上以来）的开始时间、开始时的击毁数：打通时报战绩用
  // ---- v9.10：聊天 ----
  muteUntil: number; muteReason: string;   // 禁言到什么时候（0 = 没被禁言）
  chatTok: number; chatT: number;          // 发言速度限制（令牌桶：最多连发 5 条，之后每 1.2 秒 1 条）
  // ---- v9.11：大厅管理 ----
  bot: boolean;   // true = 这是大厅里手动加的占位机器人（不是掉线的真人）；ws 恒为 null，conn 恒为 false
}
const newClientStats = () => ({ hitsIn: 0, hitsOk: 0, rej: {}, kills: 0, dmg: 0, healed: 0, casts: {}, castRej: {}, mob: {}, hurts: 0, hurtDmg: 0, downs: 0, lastCk: 0, wasDown: false, revived: 0, spectated: 0, forced: 0, phase: 0, takeovers: 0, restores: 0 });
interface Room { code: string; state: 'lobby' | 'game'; chapter: number; diff: Difficulty; slots: (Client | null)[]; mapEvents: string[]; emptySince: number; started: number; gid: number; skipVotes: Set<number>; loading: Set<number>; loadUntil: number; chat: ChatMsg[]; chatSeq: number; pvp: boolean }
let room: Room | null = null;
const clientsOf = (r: Room) => r.slots.filter((c): c is Client => !!c);
const hostOf = (r: Room) => clientsOf(r).find(c => c.host) || null;
/** 当前模式允许的座位数：合作战役 4 个，PVP 12 个（两队各 6 个） */
const roomMaxSlots = (r: Room) => r.pvp ? MAX_PVP_PLAYERS : MAX_CAMPAIGN_PLAYERS;
/** 从 PVP（允许重复英雄）切回战役（不允许）时：按座位顺序把重复的 / 这一章用不了的英雄重新分配一个 */
function dedupeHeroes(r: Room) {
  const used = new Set<HeroId>();
  for (const c of clientsOf(r)) {
    if (used.has(c.hero) || !heroesForChapter(r.chapter).includes(c.hero)) { const h = freeHero(r, undefined, c); if (h) c.hero = h; }
    used.add(c.hero);
  }
}

function lobbyInfo(r: Room): LobbyInfo {
  const h = hostOf(r);
  return {
    room: r.code, state: r.state, chapter: r.chapter, diff: r.diff, maxChapter: Math.min(CHAPTERS.length, Math.max(1, h?.unlocked || 1)), pvp: r.pvp,
    players: clientsOf(r).map(c => ({ slot: c.slot, name: c.name, hero: c.hero, ready: true, conn: c.conn, host: c.host, guest: !c.acct, bot: c.bot })),
  };
}
const broadcastLobby = () => {
  if (room) for (const c of clientsOf(room)) sendTo(c, { t: 'lobby', lobby: lobbyInfo(room) });
  // 房间进程：把房间概况报告给网关（房间列表、/rooms）
  if (CHILD && room) process.send?.({ t: 'info', state: room.state, chapter: room.chapter + 1, players: clientsOf(room).map(c => ({ slot: c.slot, name: c.name, hero: c.hero, conn: c.conn, host: c.host, guest: !c.acct, acctId: c.acct?.id || '', ip: c.ip, rtt: c.rtt, ai: !!c.ai })) });
};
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
    case 'ping': if (c) { sendTo(c, { t: 'pong', c: m.c, st: Math.round(realNow()) }); if (typeof m.r === 'number' && m.r >= 0) c.rtt = Math.min(5000, Math.round(m.r)); } return;
  }
  if (!c || !room) return;
  switch (m.t) {
    case 'lobby': {
      if (m.hero !== undefined && isHero(m.hero) && room.state === 'lobby') {
        // slot 指向别的座位：只能是房主在改一个机器人的英雄（自己改自己永远允许，不用这个字段）
        const targetSlot = typeof m.slot === 'number' ? m.slot : c.slot;
        const target = room.slots[targetSlot];
        if (!target) { /* 空位，没什么可改 */ }
        else if (targetSlot !== c.slot && (!c.host || !target.bot)) err(ws, '只能改自己的英雄，或者房主改机器人的英雄');
        else if (room.pvp) target.hero = m.hero;   // PVP：允许重复英雄，不用去重校验
        else { const h = freeHero(room, m.hero, target); if (h === m.hero) target.hero = m.hero; else err(ws, `${HEROES[m.hero].name} 已经被队友选了`); }
      }
      if (c.host && room.state === 'lobby') {
        if (typeof m.chapter === 'number' && m.chapter >= 0 && m.chapter < lobbyInfo(room).maxChapter) room.chapter = Math.floor(m.chapter);
        if (m.diff === 'easy' || m.diff === 'normal' || m.diff === 'hard') room.diff = m.diff;
        if (typeof m.pvp === 'boolean' && m.pvp !== room.pvp) {
          const newMax = m.pvp ? MAX_PVP_PLAYERS : MAX_CAMPAIGN_PLAYERS;
          const occ = room.slots.filter((x): x is Client => !!x);
          if (occ.length > newMax) err(ws, `切换模式前先把人数减到 ${newMax} 人以内（现在 ${occ.length} 人）`);
          else {
            // 压缩座位号：腾出来的位置留给新模式；人数超过原数组长度的情况不存在（数组本来就按 MAX_PVP_PLAYERS 分配）
            const next: (Client | null)[] = new Array(MAX_PVP_PLAYERS).fill(null);
            occ.forEach((x, i) => { x.slot = i; next[i] = x; });
            room.slots = next; room.pvp = m.pvp;
            if (!room.pvp) dedupeHeroes(room);   // 从 PVP（允许重复）切回战役（不允许）：把重复/这一章不能用的英雄重新分配
          }
        }
      }
      broadcastLobby(); return;
    }
    case 'lobbySlot': {
      if (room.state !== 'lobby') return;
      const from = Number(m.from), to = Number(m.to), max = roomMaxSlots(room);
      if (!Number.isInteger(from) || !Number.isInteger(to) || to < 0 || to >= max || room.slots[to]) return;
      const occ = room.slots[from]; if (!occ) return;
      if (from !== c.slot && (!c.host || !occ.bot)) { err(ws, '只能挪自己的位置，或者房主挪机器人'); return; }
      room.slots[from] = null; room.slots[to] = occ; occ.slot = to;
      broadcastLobby(); return;
    }
    case 'lobbyAddBot': {
      if (!c.host || room.state !== 'lobby') return;
      const slot = Number(m.slot), max = roomMaxSlots(room);
      if (!Number.isInteger(slot) || slot < 0 || slot >= max || room.slots[slot]) { err(ws, '这个位置不能加机器人'); return; }
      const hero = room.pvp ? HERO_IDS[slot % HERO_IDS.length] : (freeHero(room, undefined) || 'spark');
      const bot: Client = {
        ws: null, slot, name: `机器人${slot + 1}`, hero, token: '', conn: false, host: false, unlocked: CHAPTERS.length,
        ack: 0, queue: [], look: { w: 'rifle', ad: 0, rl: -1, sw: -1, sh: 0, act: '', at: 0, lo: 0 }, pose: makePose(), actor: null, enc: new AiEncoder(),
        bytesOut: 0, bytesIn: 0, framesIn: 0, dupes: 0, gaps: 0, dropped: 0, sendAt: 0, lastIn: 0,
        snaps: 0, lastSnapAt: 0, snapGapMax: 0, bufMax: 0,
        ctx: null, bucket: 1, bucketT: Date.now(), beam: null, beamAcc: 0, beamWire: null, st: newClientStats(),
        dropAt: Date.now(), ai: null, pendingRestore: false, wire0: [0, 0],
        acct: null, ip: '', rtt: 0, chT0: Date.now(), kills0: 0,
        muteUntil: 0, muteReason: '', chatTok: CHAT_BURST, chatT: Date.now(), bot: true,
      };
      room.slots[slot] = bot;
      log(`${c.name} 在座位 ${slot} 加了一个机器人（占位，还没有实际战斗 AI）`);
      broadcastLobby(); return;
    }
    case 'lobbyKick': {
      if (!c.host || room.state !== 'lobby') return;
      const slot = Number(m.slot); const target = room.slots[slot]; if (!target) return;
      if (target.bot) { room.slots[slot] = null; log(`${c.name} 移除了座位 ${slot} 的机器人`); broadcastLobby(); return; }
      if (target === c) return;   // 房主离开用「离开房间」，不走这个口子
      kickClient(target, '房主把你移出了房间');
      return;
    }
    case 'start': {
      if (!c.host || room.state !== 'lobby') return;
      if (room.pvp) { startPvpRoom(); return; }   // PVP：不走战役的英雄解锁校验和 startGame()
      const bad = clientsOf(room).find(x => !heroesForChapter(room!.chapter).includes(x.hero));
      if (bad) { err(ws, `${bad.name} 选的${HEROES[bad.hero].name}第 ${HEROES[bad.hero].firstChapter + 1} 章起才能用，请换一个英雄`); return; }
      startGame(); return;
    }
    case 'ready': {
      if (m.gid === room.gid && c.pendingRestore) restore(c);
      if (m.gid === room.gid && room.loading.delete(c.slot) && !room.loading.size) { log(`所有人加载完成（${((Date.now() - room.started) / 1000).toFixed(1)} 秒）`); room.started = Date.now(); }
      return;
    }
    case 'chat': onChat(c, m.text); return;
    case 'skip': {
      if (room.state !== 'game') return;
      if (c.host) { skipLine(); if (cine.active) skipCutscene(); return; }
      // 其他人按跳过：记一票；所有连着的人（房主断线时）都按了才跳。房主按了直接跳（上面）
      if (cine.active) { room.skipVotes.add(c.slot); if (clientsOf(room).filter(x => x.conn).every(x => room!.skipVotes.has(x.slot))) skipCutscene(); }
      return;
    }
    case 'in': {
      c.lastIn = Date.now();
      if (room.state !== 'game' || m.gid !== room.gid) return;   // 上一章的指令（换章时还在路上的）：丢掉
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
  const meta = wsMeta.get(ws) || { acct: null, ip: '' as string, muteUntil: 0, muteReason: '' };
  // 登录了：名字固定用账号名；游客：用自己填的昵称（大厅里标「游客」）
  const name = meta.acct ? meta.acct.name : String(m.name || '玩家').replace(/[<>&"]/g, '').slice(0, 12) || '玩家';
  // 重连：同一个令牌（同一个浏览器标签页），或者同一个账号（换了设备也行）回到原来的座位
  if (room && (m.token || meta.acct)) {
    const old = clientsOf(room).find(c => (m.token && c.token === m.token && (!c.acct || c.acct.id === meta.acct?.id)) || (meta.acct && c.acct?.id === meta.acct.id));
    if (old) {
      if (old.ws && old.ws !== ws) { try { old.ws.close(); } catch { /* 忽略 */ } }
      old.ws = ws; old.conn = true; old.name = name; old.sendAt = 0; old.dropAt = 0; old.wire0 = [0, 0]; old.ip = meta.ip; old.chT0 = Date.now(); old.kills0 = old.st.kills; room.emptySince = 0;
      if (meta.acct) { old.muteUntil = meta.muteUntil || 0; old.muteReason = meta.muteReason || ''; }
      sendTo(old, { t: 'welcome', slot: old.slot, token: old.token, lobby: lobbyInfo(room) });
      sendChatHist(old);
      // 游戏中重连：重新开局（客户端建地图），建好后（ready）把英雄从 AI 手里交还给他；这期间 AI 继续打，别人不用等
      if (room.state === 'game') { old.queue.length = 0; old.ack = 0; old.enc.clear(); old.pendingRestore = true; sendTo(old, startMsg(room)); }
      log(`${name} 重新连上（座位 ${old.slot}）`); broadcastLobby();
      sysChat(`${name} 重新连上了`);
      return;
    }
  }
  if (m.create) {
    if (room && clientsOf(room).some(c => c.conn)) { err(ws, `这个房间（${room.code}）已经有人了，请用房间号加入`, true); return; }
    if (room) closeRoom('新房间');
    room = { code: ROOM_CODE || newCode(), state: 'lobby', chapter: 0, diff: 'normal', slots: new Array(MAX_PVP_PLAYERS).fill(null), mapEvents: [], emptySince: 0, started: 0, gid: 0, skipVotes: new Set(), loading: new Set(), loadUntil: 0, chat: [], chatSeq: 0, pvp: false };
    log(`${name} 创建了房间 ${room.code}`);
  } else {
    if (!room || room.code !== String(m.room)) { err(ws, '房间号不对（或者房间已经关了）', true); return; }
    if (room.state === 'game') { err(ws, '游戏已经开始了（中途加入在第二版做）', true); return; }
  }
  const slot = room.slots.slice(0, roomMaxSlots(room)).findIndex(s => !s);
  if (slot < 0) { err(ws, `房间满了（最多 ${roomMaxSlots(room)} 人）`, true); return; }
  // PVP：允许重复英雄，不用去重（否则第 5 个人进房间就会因为 4 个英雄都被占而被拒绝加入）
  const hero = room.pvp ? (isHero(m.hero) ? m.hero : HERO_IDS[slot % HERO_IDS.length]) : freeHero(room, isHero(m.hero) ? m.hero : undefined);
  if (!hero) { err(ws, '没有可选的英雄了', true); return; }
  const c: Client = {
    ws, slot, name, hero, token: newToken(), conn: true, host: !clientsOf(room).length, unlocked: Math.max(1, Math.min(CHAPTERS.length, Number(m.unlocked) || 1)),
    ack: 0, queue: [], look: { w: 'rifle', ad: 0, rl: -1, sw: -1, sh: 0, act: '', at: 0, lo: 0 }, pose: makePose(), actor: null, enc: new AiEncoder(),
    bytesOut: 0, bytesIn: 0, framesIn: 0, dupes: 0, gaps: 0, dropped: 0, sendAt: 0, lastIn: 0,
    snaps: 0, lastSnapAt: 0, snapGapMax: 0, bufMax: 0,
    ctx: null, bucket: 1, bucketT: Date.now(), beam: null, beamAcc: 0, beamWire: null, st: newClientStats(),
    dropAt: 0, ai: null, pendingRestore: false, wire0: [0, 0],
    acct: meta.acct, ip: meta.ip, rtt: 0, chT0: Date.now(), kills0: 0,
    muteUntil: meta.muteUntil || 0, muteReason: meta.muteReason || '', chatTok: CHAT_BURST, chatT: Date.now(), bot: false,
  };
  room.slots[slot] = c; room.emptySince = 0;
  sendTo(c, { t: 'welcome', slot, token: c.token, lobby: lobbyInfo(room) });
  sendChatHist(c);
  if (clientsOf(room).length > 1) sysChat(`${name}${c.acct ? '' : '（游客）'} 进入了房间`);
  log(`${name} 进入房间 ${room.code}（座位 ${slot}，${HEROES[hero].name}${c.host ? '，房主' : ''}）`);
  broadcastLobby();
}
/** 断开 / 离开：大厅里直接让出座位；游戏中保留座位（他的角色原地不动，可以用同一个浏览器重连回来） */
function drop(c: Client, left: boolean) {
  if (!room) return;
  c.ws = null; c.conn = false; c.queue.length = 0;
  if (room.state === 'lobby' || (left && !c.actor)) room.slots[c.slot] = null;
  if (c.host) { c.host = false; const n = clientsOf(room).find(x => x.conn); if (n) n.host = true; else if (room.slots[c.slot]) c.host = true; }
  c.dropAt = Date.now(); c.pendingRestore = false;
  if (room.state === 'game') reportPlay(c);
  log(`${c.name} ${left ? '离开了' : '断线了'}`);
  if (room.state === 'game') {
    const how = takeover(c);
    sysChat(`${c.name} ${left ? '离开了' : '断线了'}${how === 'ai' ? ' · AI 接管' : how === 'spectate' ? ' · 先观战' : ''}`);
  } else if (clientsOf(room).some(x => x.conn)) sysChat(`${c.name} ${left ? '离开了房间' : '断线了'}`);
  if (!clientsOf(room).some(x => x.conn)) room.emptySince = Date.now();
  broadcastLobby();
}

// ---------- 开局 / 结束 ----------
const startMsg = (r: Room): S2C => ({ t: 'start', gid: r.gid, chapter: r.chapter, diff: r.diff, players: clientsOf(r).map(c => ({ slot: c.slot, name: c.name, hero: c.hero })), mapEvents: r.mapEvents });
/** 开始一章；fresh = 从大厅开始（清零统计），false = 打完一章自动接下一章（统计接着累计） */
function startGame(fresh = true) {
  const r = room!; const host = hostOf(r)!;
  r.gid++;
  clearRemotes();
  selected.mode = 'campaign'; selected.chapter = r.chapter; selected.hero = host.hero; selected.force = true;
  campaign.difficulty = r.diff; campaign.unlocked = CHAPTERS.length;
  player.name = host.name;
  for (const c of clientsOf(r)) {
    c.ack = 0; c.queue.length = 0; c.enc.clear();
    if (fresh) c.st = newClientStats();
    c.ai = null; c.pendingRestore = false; c.chT0 = Date.now(); c.kills0 = c.st.kills;
    c.beam = null; c.beamWire = null; c.bucket = 1; c.bucketT = Date.now();
    if (c === host) { c.actor = player as unknown as Actor; player.active = true; continue; }
    const a = new RemoteActor(c.hero, c.slot, c.name); a.slot = c.slot; addRemote(a); c.actor = a;
  }
  netHooks.drivePlayer = drivePlayer; netHooks.mapEvent = null;
  r.state = 'game'; r.started = Date.now();   // 先标记开局：开章时的过场 / 台词事件要能进事件队列
  startChapter(r.chapter);   // 里面会按房主的英雄 applyHero（房主的施放者就是 localCtx）
  // 施放者：房主 = localCtx（本机玩家的状态），其他人各一个
  serverCtxs.length = 0; localCtx.key = 'p' + host.slot; host.ctx = localCtx; serverCtxs.push(localCtx);
  for (const c of clientsOf(r)) if (c !== host && c.actor) { c.ctx = makeHeroCtx(c.actor as unknown as HeroBody, c.hero, 'p' + c.slot); serverCtxs.push(c.ctx); }
  r.mapEvents = []; netHooks.mapEvent = (name) => { r.mapEvents.push(name); broadcast({ t: 'mapev', name }); };
  overT = 0; overKind = ''; r.skipVotes.clear();
  // 等所有人把地图建好再开始模拟（最多 25 秒；断线的人不等）
  r.loading = new Set(clientsOf(r).filter(c => c.conn).map(c => c.slot)); r.loadUntil = Date.now() + 25000;
  openChapterLog(r.chapter);
  for (const c of clientsOf(r)) if (!c.conn) takeover(c);   // 换章时还没连回来的人：这一章也由 AI 打
  player.active = !!host.actor;
  broadcast(startMsg(r)); broadcastLobby();
  log(`房间 ${r.code} 开始：第 ${r.chapter + 1} 章《${CHAPTERS[r.chapter].title}》，${clientsOf(r).length} 人（${clientsOf(r).map(c => `${c.name}·${HEROES[c.hero].name}`).join('、')}）`);
}
/** 这一局结束，回到大厅（章节完成 / 所有人离开） */
/** PVP：开一局对战（复用 arena 地图；不走战役的章节 / 剧情 / 敌人生成系统，不设 campaign.active） */
function startPvpRoom() {
  const r = room!; r.gid++;
  clearRemotes(); serverCtxs.length = 0;
  loadMap('arena');
  resetWeapons(); resetVm(); resetEnemies(); resetOrbs(); resetTurret(); resetPickups(); resetMovers();
  stopSpawns();
  const clients = clientsOf(r);
  pvpActors.clear();
  clients.forEach((c) => {
    c.ack = 0; c.queue.length = 0; c.enc.clear(); c.st = newClientStats();
    c.ai = null; c.pendingRestore = false; c.beam = null; c.beamWire = null; c.bucket = 1; c.bucketT = Date.now();
    const spawn = ARENA_TEAM_SPAWNS[c.slot % ARENA_TEAM_SPAWNS.length];   // 按座位号找出生点(不是遍历下标)：座位号才决定队伍和具体出生位置
    if (c.host) {
      applyHero(c.hero); player.name = c.name;
      player.pos.set(spawn.pos[0], spawn.pos[1], spawn.pos[2]); player.yaw = spawn.yaw; player.pitch = 0; player.vel.set(0, 0, 0);
      player.hp = player.maxHp; player.downed = false; player.spectating = false; player.active = true;
      c.actor = player as unknown as Actor;
      localCtx.key = 'p' + c.slot; c.ctx = localCtx; serverCtxs.push(localCtx);
    } else {
      const a = new RemoteActor(c.hero, c.slot, c.name); a.slot = c.slot;
      a.pos.set(spawn.pos[0], spawn.pos[1], spawn.pos[2]); a.yaw = spawn.yaw; a.active = true;
      addRemote(a); c.actor = a;
      c.ctx = makeHeroCtx(a as unknown as HeroBody, c.hero, 'p' + c.slot); serverCtxs.push(c.ctx);
    }
    pvpActors.set(c.slot, c.actor!);   // slotOf()（src/pvp/mode.ts）靠这个表反查座位号（上面两个分支都已经赋值，这里一定非空）
  });
  netHooks.drivePlayer = drivePlayer; netHooks.mapEvent = null;
  r.state = 'game'; r.started = Date.now(); r.mapEvents = []; overT = 0; overKind = ''; r.skipVotes.clear();
  r.loading = new Set(clients.filter(c => c.conn).map(c => c.slot)); r.loadUntil = Date.now() + 25000;
  pvpStart(clients.map(c => c.slot));
  game.mode = 'play';
  broadcast({ t: 'start', gid: r.gid, chapter: -1, diff: r.diff, players: clients.map(c => ({ slot: c.slot, name: c.name, hero: c.hero })), mapEvents: [] });
  broadcastLobby();
  log(`房间 ${r.code} 开始 PVP 对战，${clients.length} 人（${clients.map(c => `${c.name}·${HEROES[c.hero].name}`).join('、')}）`);
}
/** PVP：收局，回到大厅（时间到 / 有人杀满 / 所有人都走了走到这个口子） */
function endPvpRoom(reason: string) {
  const r = room; if (!r || r.state !== 'game' || !r.pvp) return;
  game.mode = 'menu'; clearRemotes(); player.active = true;
  netHooks.drivePlayer = null; netHooks.mapEvent = null; serverCtxs.length = 0;
  pvpEnd();
  for (const c of clientsOf(r)) { c.actor = null; c.ctx = null; c.ai = null; c.pendingRestore = false; c.queue.length = 0; if (!c.conn) r.slots[c.slot] = null; }
  if (!hostOf(r)) { const n = clientsOf(r).find(x => x.conn); if (n) n.host = true; }
  r.state = 'lobby'; log(`房间 ${r.code} 回到大厅（PVP）：${reason}`);
  broadcastLobby();
}
function endGame(reason: string) {
  const r = room; if (!r || r.state !== 'game') return;
  if (r.pvp) { endPvpRoom(reason); return; }   // PVP 房间走自己的收尾（pvpEnd() 等），不碰战役的 leaveCampaign()
  leaveCampaign(); game.mode = 'menu'; clearRemotes(); overKind = ''; player.active = true;
  netHooks.drivePlayer = null; netHooks.mapEvent = null; serverCtxs.length = 0;
  for (const c of clientsOf(r)) { c.actor = null; c.ctx = null; c.ai = null; c.pendingRestore = false; c.queue.length = 0; if (!c.conn) r.slots[c.slot] = null; }
  if (!hostOf(r)) { const n = clientsOf(r).find(x => x.conn); if (n) n.host = true; }
  r.state = 'lobby'; log(`房间 ${r.code} 回到大厅：${reason}`);
  broadcastLobby();
}
function closeRoom(reason: string) {
  if (!room) return;
  endGame(reason);
  for (const c of clientsOf(room)) { if (c.ws) err(c.ws, '房间已关闭：' + reason, true); }
  log(`房间 ${room.code} 关闭：${reason}`); room = null;
  if (CHILD) { process.send?.({ t: 'closed', reason }); setTimeout(() => process.exit(0), 300); }
}

// ---------- 输入指令 ----------
const _cmd = makeCmd();
const num = (v: unknown, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
/** 指令解码（带移动修正；速度限制在合理范围内，防止坏数据把人弹飞） */
const decode = (w: WireCmd, c: MoveCmd) => {
  c.mx = clamp(num(w[2]), -1.5, 1.5); c.my = clamp(num(w[3]), -1.5, 1.5); c.jump = !!w[4]; c.yaw = num(w[5]); c.pitch = clamp(num(w[6]), -1.6, 1.6); c.use = !!w[7]; c.ads = !!w[8]; c.scoped = !!w[9]; c.fire = false;
  c.sm = clamp(num(w[10], 1), 0.3, 1.2); c.ck = Math.floor(clamp(num(w[11]), 0, 4));
  const V = 45; c.cvx = clamp(num(w[12]), -V, V); c.cvy = clamp(num(w[13]), -V, V); c.cvz = clamp(num(w[14]), -V, V);
  const f = num(w[15]); c.ng = !!(f & 1); c.ov = !!(f & 2); c.pu = !!(f & 4);
  c.ovx = clamp(num(w[16]), -V, V); c.ovy = clamp(num(w[17]), -V, V); c.ovz = clamp(num(w[18]), -V, V);
  c.pvx = clamp(num(w[19]), -8, 8); c.pvz = clamp(num(w[20]), -8, 8);   // 外力推动（引力脉冲 3.6 m/s）
  return c;
};
const clientOf = (a: Actor) => room ? clientsOf(room).find(c => c.actor === a) || null : null;
/** 房主的指令驱动本机玩家（在 updatePlayer 里调用） */
function drivePlayer(_dt: number) {
  const c = clientOf(player as unknown as Actor);
  if (c?.ai) { ackAll(c); player.use = false; return; }   // AI 接管中：他的指令丢掉（重连后还没交还）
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
    const a = c.actor; if (c.ai) { ackAll(c); continue; }
    if (!(a instanceof RemoteActor) || !c.queue.length) continue;
    const look = lookPose(c);
    for (const w of c.queue) { a.netQ.push({ t: 0, dt: w[1], cmd: decode(w, makeCmd()), look }); c.ack = w[0]; }
    c.queue.length = 0;
  }
}

// ---------- v9.10：聊天 ----------
const CHAT_BURST = 5, CHAT_REFILL_MS = 1200, CHAT_KEEP = 60;
/** 聊天设置（网关告诉我们：后台可以改）：屏蔽词、聊天开关 */
const chatCfg = { on: true, filter: [] as string[] };
/** 去掉控制字符、零宽字符、方向控制符；合并空白；截断 */
function cleanText(s: unknown) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
}
/** 屏蔽词换成同样长度的 *（不分大小写） */
function filterText(s: string) {
  let out = s;
  for (const w of chatCfg.filter) { if (!w) continue; const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'); out = out.replace(re, (m) => '*'.repeat([...m].length)); }
  return out;
}
const chatMs = (until: number) => { const m = Math.ceil((until - Date.now()) / 60000); return m >= 60 * 24 * 365 ? '永久' : m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分钟` : `${m} 分钟`; };
/** 记一条、发给房间里所有人、报给网关（后台的聊天记录） */
function pushChat(m: Omit<ChatMsg, 'id' | 't'>) {
  if (!room) return null;
  const msg: ChatMsg = { id: ++room.chatSeq, t: Date.now(), ...m };
  room.chat.push(msg); if (room.chat.length > CHAT_KEEP) room.chat.splice(0, room.chat.length - CHAT_KEEP);
  for (const c of clientsOf(room)) sendTo(c, { t: 'chat', m: msg });
  if (CHILD) process.send?.({ t: 'chat', m: { ...msg, acctId: m.sys ? '' : (room.slots[m.slot]?.acct?.id || '') } });
  return msg;
}
/** 只给一个人看的系统消息（发言太快、被禁言…） */
function sysTo(c: Client, text: string) { sendTo(c, { t: 'chat', m: { id: 0, t: Date.now(), slot: -1, name: '系统', guest: false, text, sys: true } }); }
/** 系统消息（谁进来了、谁掉线了、公告） */
function sysChat(text: string) { pushChat({ slot: -1, name: '系统', guest: false, text, sys: true }); }
/** 玩家发言：检查禁言、速度、长度，过滤屏蔽词 */
function onChat(c: Client, raw: unknown) {
  if (!room) return;
  const ws = c.ws; if (!ws) return;
  const say = (msg: string) => sysTo(c, msg);
  if (!chatCfg.on) { say('管理员关闭了聊天'); return; }
  if (c.muteUntil > Date.now()) { say(`你被禁言了（还有 ${chatMs(c.muteUntil)}）${c.muteReason ? '：' + c.muteReason : ''}`); return; }
  const text = cleanText(raw); if (!text) return;
  const now = Date.now();
  c.chatTok = Math.min(CHAT_BURST, c.chatTok + (now - c.chatT) / CHAT_REFILL_MS); c.chatT = now;
  if (c.chatTok < 1) { say('发言太快了，休息一下'); return; }
  c.chatTok -= 1;
  pushChat({ slot: c.slot, name: c.name, guest: !c.acct, text: filterText(text), hero: c.hero });
}
/** 进房间 / 重连：补发最近 30 条 */
function sendChatHist(c: Client) { if (room) sendTo(c, { t: 'chatHist', l: room.chat.slice(-30) }); }

// ---------- v9.9：账号 ----------
/** 网关交来的连接带着账号和 IP（按 WebSocket 记下来，hello 时用） */
const wsMeta = new WeakMap<WebSocket, { acct: { id: string; name: string } | null; ip: string; muteUntil?: number; muteReason?: string }>();
/** 中途离开 / 掉线：把这一章玩了多久记到账号上（打通时的完整战绩另算） */
function reportPlay(c: Client) {
  if (!c.acct) return;
  const secs = Math.round((Date.now() - c.chT0) / 1000);
  if (secs > 5) process.send?.({ t: 'play', id: c.acct.id, secs });
  c.chT0 = Date.now();
}
/** 管理员踢人：告诉他原因，断开；游戏中他的英雄交给 AI，座位让出来 */
function kickClient(c: Client, reason: string) {
  if (!room) return;
  const ws = c.ws;
  if (ws) { err(ws, reason, true); setTimeout(() => { try { ws.close(); } catch { /* 忽略 */ } }, 200); }
  if (c.conn) drop(c, true);
  room.slots[c.slot] = null; c.token = '';   // 令牌作废：不能用它再连回这个座位
  if (c.host) { c.host = false; const n = clientsOf(room).find(x => x.conn); if (n) n.host = true; }
  broadcastLobby();
  sysChat(`${c.name} 被管理员移出了房间`);
  log(`踢出 ${c.name}：${reason}`);
  process.send?.({ t: 'ev', type: 'kick', text: `${c.name} 被移出：${reason}` });
}
/** 管理员公告：游戏中显示成横幅 + 消息；大厅里显示在联机页 */
function announce(text: string) { if (!room) return; for (const c of clientsOf(room)) sendTo(c, { t: 'notice', text }); sysChat('📢 管理员公告：' + text); }
/** 给后台看的简报（每 5 秒一次） */
let cpuPrev = process.cpuUsage(), cpuPrevT = Date.now(), lastBriefBytes = new Map<number, number>(), lastBriefT = Date.now();
function brief() {
  const r = room, now = Date.now(), cu = process.cpuUsage(cpuPrev), dt = Math.max(1, now - cpuPrevT);
  cpuPrev = process.cpuUsage(); cpuPrevT = now;
  const recent = tickMs.slice(-900), bdt = Math.max(0.5, (now - lastBriefT) / 1000); lastBriefT = now;
  let kbps = 0;
  const players = r ? clientsOf(r).map(c => {
    const out = wire(c).out, prev = lastBriefBytes.get(c.slot) ?? out; lastBriefBytes.set(c.slot, out);
    const k = Math.max(0, (out - prev) / 1024 / bdt); kbps += k;
    return { slot: c.slot, rtt: c.rtt, kbps: Math.round(k * 10) / 10 };
  }) : [];
  return {
    tick: { p50: pct(recent, 0.5), p95: pct(recent, 0.95), max: pct(recent, 1) }, rssMB: Math.round(process.memoryUsage().rss / 1048576),
    cpu: Math.round((cu.user + cu.system) / 1000 / dt * 1000) / 10, mode: game.mode,
    chapter: R.ch ? R.idx + 1 : 0, step: R.ch ? R.i + 1 : 0, steps: R.ch?.steps.length ?? 0, text: R.ch?.steps[R.i]?.text ?? '',
    enemies: enemies.filter(e => e.alive).length, secs: r?.started ? Math.round((now - r.started) / 1000) : 0, kbpsOut: Math.round(kbps * 10) / 10, players,
  };
}

// ---------- M5e：掉线接管 / 重连交还 ----------
/** AI 接管期间：他发来的指令直接确认掉（客户端的历史记录会被清掉，不会越攒越多） */
function ackAll(c: Client) { if (c.queue.length) { c.ack = c.queue[c.queue.length - 1][0]; c.queue.length = 0; } }
/**
 * 掉线：他的英雄交给 AI 队友（和单机战役里的 AI 补位是同一套）；白鹭没有 AI，按阵亡观战处理（到下一个存档点复活）
 * 返回 'ai' / 'spectate' / ''（不需要处理）
 */
function takeover(c: Client): 'ai' | 'spectate' | '' {
  const a = c.actor; if (!a || !room || room.state !== 'game' || c.ai || !a.active) return '';
  c.st.takeovers++;
  if (c.hero === 'egret') {
    if (a.spectating) return 'spectate';
    if (a === (player as unknown as Actor)) { player.downed = false; player.spectating = true; player.hp = 0; }
    else (a as RemoteActor).spectate();
    return 'spectate';
  }
  const frac = a.downed || a.spectating ? 0.5 : clamp(a.hp / Math.max(1, a.maxHp), 0.3, 1);
  const m = spawnMate(c.hero as MateId, a.pos.clone(), a.yaw + Math.PI);
  m.hp = m.def.hp * frac; m.countScale = false;
  if (a === (player as unknown as Actor)) { player.active = false; player.vel.set(0, 0, 0); }
  else { const r = a as RemoteActor; r.netQ.length = 0; dropRemote(r); }
  c.ai = m;
  log(`${c.name} 的${HEROES[c.hero].name}由 AI 接管`);
  return 'ai';
}
/** 重连（客户端地图建好了）：从 AI 手里交还，站在 AI 现在的位置，生命按 AI 的比例 */
function restore(c: Client) {
  const m = c.ai, a = c.actor; c.pendingRestore = false;
  if (!m || !a || !room || room.state !== 'game') return;
  a.pos.copy(m.pos); a.vel.set(0, 0, 0); a.yaw = m.yaw + Math.PI;
  a.downed = false; a.spectating = false; a.reviveP = 0; a.rescueP = 0;
  a.hp = a.maxHp * clamp(m.down ? 0.3 : m.hp / m.def.hp, 0.2, 1);
  m.remove(); const i = mates.indexOf(m); if (i >= 0) mates.splice(i, 1);
  if (a === (player as unknown as Actor)) player.active = true;
  else { const r = a as RemoteActor; r.netQ.length = 0; addRemote(r); }
  c.ai = null; c.st.restores++;
  log(`${c.name} 接回了自己的${HEROES[c.hero].name}`);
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
    if (nid < 0) {   // PVP：负数 nid 编码的是目标座位号（slot = -1-nid），见 src/pvp/mode.ts 顶部注释
      if (!room?.pvp) { rej('不在PVP房间'); continue; }
      const slot = -1 - nid;
      const tc = clientsOf(room).find(x => x.slot === slot);
      const target = tc?.actor;
      if (!tc || !target || tc === c || !target.active || target.downed || target.spectating || target.hp <= 0) { rej('PVP目标不对'); continue; }
      if (pvpTeamOf(c.slot) === pvpTeamOf(slot)) { rej('打到队友了'); continue; }   // 两队各 6 个座位，同队不计伤害
      if (!hitsCapsule(target, p, 0.6)) { rej('没打在目标身上'); continue; }
      const base = def.kind === 'rail' && def.rail ? lerp(def.rail.minDmg, def.rail.maxDmg, clamp(ch, 0, 1)) : def.kind === 'pellets' ? def.dmg * falloff(def, dist) : def.dmg;
      c.st.hitsOk++;
      const head = !!(fl & 1), mul = clamp(mulIn, 1, 3);
      const dmg = base * (head ? def.headMul : mul);
      pvpRecordHit(target, c.slot);
      const hp0 = target.hp; target.hurt(dmg, p);
      c.st.dmg += Math.max(0, hp0 - Math.max(0, target.hp));
      continue;
    }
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
    const dn = !!(a.downed || a.spectating); if (dn && !c.st.wasDown) { c.st.downs++; if (clog.cur) clog.cur.downs++; }
    // 倒地之后：站起来了 = 被扶起；进了观战 = 没扶起来
    const ph = a.spectating ? 2 : a.downed ? 1 : 0, was = c.st.phase ?? 0;
    if (was === 1 && ph === 0) { c.st.revived++; if (clog.cur) clog.cur.revived++; }
    if (was === 1 && ph === 2) { c.st.spectated++; if (clog.cur) clog.cur.spectated++; }
    c.st.phase = ph; c.st.wasDown = dn;
  }
}
let downT = 40;
/** 联网测试：隔一段时间把一个站着的真人打倒（任务刚开始 / 电梯上 / Boss 阶段转换时也照打，看规则扛不扛得住） */
function testDown() {
  downT -= DT; if (downT > 0 || !room) return;
  downT = TEST_DOWN;
  const cand = clientsOf(room).filter(c => c.conn && c.actor && c.actor.active && !c.actor.downed && !c.actor.spectating && c.actor.hp > 0);
  if (cand.length < 2) return;   // 只剩一个人站着：不打（否则直接全灭）
  const c = cand[Math.floor(Math.random() * cand.length)], a = c.actor!;
  a.tempArmor = 0; a.hurt(1e5, new V3(a.pos.x + 1, a.pos.y, a.pos.z));
  if (a.downed || a.spectating) { c.st.forced++; if (clog.cur) clog.cur.forced++; log(`测试：把 ${c.name} 打倒了`); }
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
    const m = a as unknown as Mate;
    return [key, rd(a.pos.x), rd(a.pos.y), rd(a.pos.z), rd(a.vel.x), rd(a.vel.y), rd(a.vel.z), rd(P.yaw, 1000), rd(P.pitch, 1000), flags | 1, Math.round(a.hp), Math.round(a.maxHp), P.weapon, rd(P.ads), rd(P.reload), rd(P.swap), P.shot, P.act, rd(P.actT), rd(P.low), Math.round(a.tempArmor ?? 0), a.downed ? rd(m.revive / 1.5) : 0, a.downed ? rd(m.downT, 10) : 0];
  }
  const c = clientOf(a), L = a instanceof RemoteActor ? null : c?.look;
  const look = a instanceof RemoteActor ? { w: a.look.weapon, ad: a.look.ads, rl: a.look.reload, sw: a.look.swap, sh: a.look.shot, act: a.look.act, at: a.look.actT, lo: a.look.low } : (L || { w: 'rifle', ad: 0, rl: -1, sw: -1, sh: 0, act: '', at: 0, lo: 0 });
  const pitch = (a as any).pitch ?? 0;
  // 本机玩家的位置要精确到毫米（客户端拿它比对预测结果）
  return [key, rd(a.pos.x, 1000), rd(a.pos.y, 1000), rd(a.pos.z, 1000), rd(a.vel.x, 1000), rd(a.vel.y, 1000), rd(a.vel.z, 1000), rd(a.yaw, 1e4), rd(pitch, 1e4), flags, Math.round(a.hp), Math.round(a.maxHp), look.w, rd(look.ad), rd(look.rl), rd(look.sw), look.sh, look.act, rd(look.at), rd(look.lo), Math.round(a.tempArmor ?? 0), a.downed ? rd(Math.max(a.reviveP, a.rescueP)) : 0, a.downed ? rd(a.downT, 10) : 0];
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
  const CP = campaignWire();
  const M: WireMover[] = movers.map(m => [moverKey(m), rd(m.pos.x, 1000), rd(m.pos.y, 1000), rd(m.pos.z, 1000), m.at]);
  // PVP：把实时比分一起发给所有人，客户端不用自己拼事件历史，断线重连/后进房间的人也能立刻看到正确比分
  const PVP: [number, number, number][] | undefined = r.pvp ? [...pvpState.scores.entries()].map(([slot, s]) => [slot, s.kills, s.deaths]) : undefined;
  const numeric = snapN++ % 4 === 0, alive = new Set(live.map(e => e.nid));
  for (const c of clientsOf(r)) {
    if (!c.conn) continue;
    if (numeric) c.enc.retain(alive);
    const E = base.map((b, i) => { const x = b.slice() as WireEnemy; const nid = live[i].nid; x[12] = c.enc.diff(nid, live[i].ai, actorKey, numeric, (snapN + nid) % 20 === 0); return x; });
    const x = c.ctx, me = x ? { u: Math.round(x.ult.charge), en: Math.round(x.st.energy), br: rd(x.st.brokenT), ut: rd(x.st.ultT) } : undefined;
    sendTo(c, { t: 'snap', st, ack: c.ack, a: A, e: E, m: M, mode: game.mode, me, g: G, cp: CP, pvp: PVP }, true);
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
  if (r.loading.size) {   // 有人还在加载地图：游戏暂停（快照照发）
    for (const s of r.loading) if (!r.slots[s]?.conn) r.loading.delete(s);
    if (r.loading.size && Date.now() < r.loadUntil) return;
    if (r.loading.size) { log(`等加载超时（座位 ${[...r.loading].join('、')}），先开始`); r.loading.clear(); }
  }
  feedRemotes();
  processBeams();   // 光束连着谁：要在模拟之前设好（扶人、AI 队友读它）
  if (TEST_ULT && game.mode === 'play') testUlt();
  if (TEST_DOWN && game.mode === 'play' && !cine.active) testDown();
  const t0 = realNow();
  try { frame(DT); } catch (e) { log('模拟出错：' + String((e as Error)?.stack || e).split('\n').slice(0, 3).join(' ← ')); }
  const ms = realNow() - t0; tickMs.push(ms); if (tickMs.length > 9000) tickMs.splice(0, 3000);
  if (TEST_ENEMIES && game.mode === 'play') testSpawns();
  trackClients(); trackCampaign();
  if (r.pvp) updatePvp(true);   // PVP：重生 + 判定比赛是否结束（结束时 pvpHooks.onMatchEnd 会自己收尾）
  // 消息（存档、队友加入、穹顶展开…）转给客户端；击杀信息走击杀事件，炮台部署客户端自己会显示；
  // 「你已阵亡 / 你已复活」说的是服务器上的本机玩家（房主），客户端看自己的状态自己显示；「XX 倒下了」客户端自己显示
  for (const ev of netEvents.drain()) {
    if (ev.type === 'feed' && typeof ev.a === 'string' && !/击毁|暴击|▸|部署|你已|倒下了/.test(ev.a)) broadcast({ t: 'feed', html: ev.a });
    else if (ev.type === 'banner' && Date.now() - r.started > 1500) { const b = ev.a as { title: string; sub: string }; pushEv({ k: 'banner', t: b.title, s: b.sub }); }
  }
  if (game.mode === 'over') {
    if (!overKind) {
      const failed = document.getElementById('overSub')?.textContent === 'MISSION FAILED';
      overKind = failed ? 'fail' : 'win'; overT = 0;
      if (failed) { pushEv({ k: 'fail' }); wipes++; if (clog.cur) clog.cur.wipes++; }
      else onWin();
    }
    overT += DT;
    if (overKind === 'fail' && overT > 3) { overKind = ''; pushEv({ k: 'retry' }); retryFromCheckpoint(); }
    if (overKind === 'win' && overT > WIN_WAIT) { overKind = ''; nextChapter(); return; }
  } else overKind = '';
  if (evq.length) broadcast({ t: 'ev', l: evq.splice(0) });   // 事件可靠发送（不参与模拟丢包）
}
let wipes = 0;
let overKind: '' | 'fail' | 'win' = '';
const WIN_WAIT = 8;   // 章节完成后几秒开始下一章
/** 下一章：联网战役测试按列表走，否则下一章；没有了就回大厅 */
function nextIdx(cur: number) {
  if (TEST_CHAPTERS.length) { const k = TEST_CHAPTERS.indexOf(cur); return k >= 0 && k + 1 < TEST_CHAPTERS.length ? TEST_CHAPTERS[k + 1] : -1; }
  return cur + 1 < CHAPTERS.length ? cur + 1 : -1;
}
function onWin() {
  const r = room!, idx = R.idx, next = nextIdx(idx);
  const h = hostOf(r); if (h) h.unlocked = Math.max(h.unlocked, Math.min(CHAPTERS.length, idx + 2));
  for (const c of clientsOf(r)) c.unlocked = Math.max(c.unlocked, Math.min(CHAPTERS.length, idx + 2));
  const secs = Math.round((performance.now() - campaign.t0) / 1000);
  pushEv({ k: 'win', ch: idx, last: idx + 1 >= CHAPTERS.length, next, secs, kills: game.kills, deaths: campaign.deaths, wait: WIN_WAIT });
  // 账号战绩：每个登录了的、打到最后还连着的人记一次「打通」（游戏时长从他这一章连上开始算）
  for (const c of clientsOf(r)) if (c.acct && c.conn) { process.send?.({ t: 'result', id: c.acct.id, chapter: idx, secs: Math.round((Date.now() - c.chT0) / 1000), kills: c.st.kills - c.kills0 }); c.chT0 = Date.now(); c.kills0 = c.st.kills; }
  if (clog.cur) { clog.cur.result = 'win'; closeStepLog(); clog.cur.secs = Math.round((Date.now() - clog.cur.t0) / 1000); clog.cur.kills = game.kills; }
  log(`第 ${idx + 1} 章《${CHAPTERS[idx].title}》完成：${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}，击毁 ${game.kills}，读档 ${campaign.deaths}${next >= 0 ? `，${WIN_WAIT} 秒后开始第 ${next + 1} 章` : ''}`);
}
function nextChapter() {
  const r = room; if (!r) return;
  const next = nextIdx(R.idx);
  if (next < 0) { clog.done = true; endGame('战役完成'); return; }
  r.chapter = next;
  const fresh = false;
  // 下一章还没登场的英雄（渡鸦第 3 章起）：换一个能用的
  for (const c of clientsOf(r)) if (!heroesForChapter(next).includes(c.hero)) { const h = freeHero(r, undefined, c); if (h) c.hero = h; }
  startGame(fresh);
}

// ---------- 战役记录（联网战役测试的报告用）----------
interface StepLog { n: number; text: string; type: string; secs: number; assists: string[]; wipes: number }
interface ChLog { n: number; title: string; result: 'running' | 'win'; t0: number; secs: number; steps: StepLog[]; wipes: number; downs: number; assists: number; kills: number; forced: number; revived: number; spectated: number }
const clog = { chapters: [] as ChLog[], cur: null as ChLog | null, step: null as StepLog | null, stepT0: 0, lastI: -1, done: false };
function openChapterLog(idx: number) {
  if (clog.cur && clog.cur.result === 'running') closeStepLog();
  clog.cur = { n: idx + 1, title: CHAPTERS[idx].title, result: 'running', t0: Date.now(), secs: 0, steps: [], wipes: 0, downs: 0, assists: 0, kills: 0, forced: 0, revived: 0, spectated: 0 };
  clog.chapters.push(clog.cur); clog.step = null; clog.lastI = -1;
}
function closeStepLog() { if (clog.step) clog.step.secs += Math.round((Date.now() - clog.stepT0) / 1000); clog.step = null; }
function trackCampaign() {
  const C = clog.cur; if (!C || !R.ch || C.result !== 'running') return;
  if (R.i !== clog.lastI) {
    closeStepLog(); clog.lastI = R.i;
    const st = R.ch.steps[R.i];
    let s = C.steps.find(x => x.n === R.i + 1);
    if (!s) { s = { n: R.i + 1, text: st.text, type: st.obj.type, secs: 0, assists: [], wipes: 0 }; C.steps.push(s); }
    clog.step = s; clog.stepT0 = Date.now();
  }
  C.secs = Math.round((Date.now() - C.t0) / 1000);
  // 协助：同一步卡住太久（按真实时间；每协助一次，下一次的门槛再加一倍）
  const S = clog.step;
  if (TEST_ASSIST && S && game.mode === 'play' && R.started && !R.ending && (Date.now() - clog.stepT0) / 1000 > STEP_TIMEOUT * (1 + S.assists.length)) assistStep(S);
}
function assistStep(S: StepLog) {
  const o = R.ch!.steps[R.i].obj;
  if (o.type === 'kill' || o.type === 'boss') {
    stopSpawns(); let n = 0;
    for (const e of enemies) if (e.alive) { damageEnemy(e, 1e6, false, e.pos, new V3(0, 0, 1), 'self'); n++; }
    S.assists.push(`清掉剩余 ${n} 个敌人`);
  } else {
    const p = objInfo.pos ?? (o.type === 'defend' || o.type === 'hack' ? new V3(o.at[0], 0, o.at[1]) : null);
    if (p) { let k = 0; for (const b of bodies()) { b.pos.set(p.x + (k % 2 ? 0.8 : -0.8), p.y + 0.05, p.z + 0.6 + Math.floor(k / 2) * 0.8); b.vel.set(0, 0, 0); k++; } S.assists.push(`把 ${k} 个真人传送到目标 (${Math.round(p.x)}, ${Math.round(p.z)})`); }
    else S.assists.push('超时（没有目标位置，无法协助）');
  }
  if (clog.cur) clog.cur.assists++;
  log(`协助：第 ${R.idx + 1} 章「${S.text}」—— ${S.assists[S.assists.length - 1]}`);
}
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
  // 房间里没人连着：游戏中等 5 分钟（等人重连）、大厅里等 1 分钟、一个座位都没有了 10 秒就关
  if (room && room.emptySince) {
    const lim = room.state === 'game' ? 300000 : clientsOf(room).length ? 60000 : 10000;
    if (Date.now() - room.emptySince > lim) closeRoom('所有人都离开了');
  }
  // 游戏中掉线超过 5 分钟：让出座位（他的英雄继续由 AI 打）
  if (room?.state === 'game') for (const c of clientsOf(room)) if (!c.bot && !c.conn && c.dropAt && Date.now() - c.dropAt > 300000) { room.slots[c.slot] = null; log(`${c.name} 掉线超过 5 分钟，让出座位`); broadcastLobby(); }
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
/** 联网自动测试：开始正式计时，清掉开局阶段的统计 */
function resetStats() {
  tickMs.length = 0; wake.gaps.length = 0; wake.late = 0; wake.skipped = 0;
  wipes = 0;
  if (room) for (const c of clientsOf(room)) {
    const lc = c.st.lastCk, wd = c.st.wasDown, ph = c.st.phase; c.st = newClientStats(); c.st.lastCk = lc; c.st.wasDown = wd; c.st.phase = ph;
    c.snaps = 0; c.lastSnapAt = 0; c.snapGapMax = 0; c.bufMax = 0; c.bytesOut = 0; c.bytesIn = 0; c.framesIn = 0; c.dupes = 0; c.gaps = 0; c.dropped = 0;
    const s = wire(c); c.wire0 = [s.out, s.in];
  }
}
/** 这个连接在网线上实际收发的字节数（压缩之后；包括 WebSocket 帧头） */
function wire(c: Client) { const s = (c.ws as any)?._socket; return { out: s?.bytesWritten ?? 0, in: s?.bytesRead ?? 0 }; }
function stats() {
  const r = room;
  return {
    pid: process.pid, code: ROOM_CODE || r?.code || '',
    uptime: Math.round(process.uptime()), node: process.version, lag: LAG, jitter: JITTER, loss: LOSS * 100, god: net.god,
    tick: { n: tickMs.length, p50: pct(tickMs, 0.5), p95: pct(tickMs, 0.95), p99: pct(tickMs, 0.99), max: pct(tickMs, 1) },
    wake: { p50: pct(wake.gaps, 0.5), p95: pct(wake.gaps, 0.95), max: pct(wake.gaps, 1), late: wake.late, skippedSnaps: wake.skipped },
    rssMB: Math.round(process.memoryUsage().rss / 1048576), mode: game.mode, enemies: enemies.filter(e => e.alive).length, actors: actors.filter(a => a.active).length,
    enemyList: enemies.filter(e => e.alive).map(e => [e.nid, e.type.id, rd(e.pos.x), rd(e.pos.z), String(e.ai.state ?? e.ai.st ?? '')]),
    testEnemies: TEST_ENEMIES, testUlt: TEST_ULT, wipes, kills: game.kills,
    chat: room ? room.chat.slice(-20) : [],
    campaign: { done: clog.done, testChapters: TEST_CHAPTERS.map(i => i + 1), stepTimeout: STEP_TIMEOUT, chapter: R.ch ? R.idx + 1 : 0, step: R.ch ? R.i + 1 : 0, steps: R.ch?.steps.length ?? 0, text: R.ch?.steps[R.i]?.text ?? '', chapters: clog.chapters.map(c => ({ ...c, t0: undefined })) },
    room: r ? { code: r.code, state: r.state, chapter: r.chapter + 1, diff: r.diff, secs: r.started ? Math.round((Date.now() - r.started) / 1000) : 0, pvp: r.pvp } : null,
    pvp: r?.pvp ? { active: pvpState.active, scores: [...pvpState.scores.entries()].map(([slot, s]) => ({ slot, name: clientsOf(r).find(x => x.slot === slot)?.name ?? ('座位' + slot), ...s })) } : null,
    clients: r ? clientsOf(r).map(c => ({ slot: c.slot, name: c.name, hero: c.hero, conn: c.conn, host: c.host, ack: c.ack, queue: c.queue.length, framesIn: c.framesIn, dupes: c.dupes, gaps: c.gaps, dropped: c.dropped, m5c: { ...c.st, lastCk: undefined, wasDown: undefined, phase: undefined, healed: Math.round(c.st.healed), dmg: Math.round(c.st.dmg), hurtDmg: Math.round(c.st.hurtDmg), ult: c.ctx ? Math.round(c.ctx.ult.charge) : 0 }, snaps: c.snaps, snapGapMax: Math.round(c.snapGapMax), bufMaxKB: Math.round(c.bufMax / 1024), kbOut: Math.round(c.bytesOut / 1024), kbIn: Math.round(c.bytesIn / 1024), wireKbOut: Math.round((wire(c).out - c.wire0[0]) / 1024), wireKbIn: Math.round((wire(c).in - c.wire0[1]) / 1024), ai: !!c.ai, pos: c.actor ? [rd(c.actor.pos.x), rd(c.actor.pos.y), rd(c.actor.pos.z)] : null })) : [],
  };
}
function serveHttp(req: IncomingMessage, res: ServerResponse) {
  const url = (req.url || '/').split('?')[0];
  if (url === '/stats/reset') { resetStats(); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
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
  // ---- PVP 接线：击杀 / 比赛结束 → NetEv（复用现有的可靠事件管道，不新开协议通道）----
  pvpHooks.onKill = (killerSlot, victimSlot) => {
    const r = room; if (!r) return;
    const kc = killerSlot >= 0 ? clientsOf(r).find(x => x.slot === killerSlot) : undefined;
    const vc = clientsOf(r).find(x => x.slot === victimSlot);
    if (!vc) return;
    if (kc) kc.st.kills++;   // 和打死 AI 敌人用同一个计数字段，/stats 和自动测试脚本不用分 PVP / 战役两套逻辑
    pushEv({ k: 'pvpKill', killer: kc ? 'p' + kc.slot : '', killerName: kc?.name ?? '环境', victim: 'p' + vc.slot, victimName: vc.name });
  };
  pvpHooks.onMatchEnd = (scores) => {
    const r = room; if (!r) return;
    const rows = scores.map((s, i) => { const c = clientsOf(r).find(x => x.slot === s.slot); return `${i + 1}. ${c?.name ?? ('座位' + s.slot)} —— ${s.kills} 杀 ${s.deaths} 死`; });
    pushEv({ k: 'pvpEnd', text: rows.join('<br>') });
    endPvpRoom('比赛结束');
  };
  gearHooks.onThrow = (from, vel, fuse) => pushEv({ k: 'nade', from: [rd(from.x, 1000), rd(from.y, 1000), rd(from.z, 1000)], v: [rd(vel.x, 1000), rd(vel.y, 1000), rd(vel.z, 1000)], fuse, by: castingBy });
  gearHooks.onResurrect = (at, r) => pushEv({ k: 'res', at: [rd(at.x), rd(at.y), rd(at.z)], r });
  // 台词 / 过场：服务器开始显示就广播；过场开始时清掉上一次的跳过投票
  netHooks.fillUlt = (hero) => { const c = serverCtxs.find(x => x.st.hero.id === hero) ?? localCtx; c.ult.charge = c.ult.cost; };
  dialogueNet.onShow = (l, u) => pushEv({ k: 'line', who: l.who, text: l.text, u });
  cineNet.onPlay = (shots) => { room?.skipVotes.clear(); pushEv({ k: 'cine', shots }); };
  cineNet.onEnd = () => pushEv({ k: 'cineEnd' });
  const killed = hooks.onEnemyKilled;
  hooks.onEnemyKilled = (name, crit, source) => {
    killed(name, crit, source);
    const by = source === 'player' ? curCtx().key : source;
    pushEv({ k: 'kill', nid: killInfo.nid, by, crit, name });
    if (source === 'player' && room) { const c = clientsOf(room).find(x => 'p' + x.slot === by); if (c) c.st.kills++; }
  };
  log(`游戏规则加载完成（${Math.round(realNow() - t0)}ms）`);
  // WebSocket：开 permessage-deflate 压缩（快照是重复很多的 JSON，压缩后只有原来的几分之一；浏览器自动支持）
  const wss = new WebSocketServer({
    noServer: true, maxPayload: 256 * 1024,
    perMessageDeflate: { zlibDeflateOptions: { level: 4, memLevel: 7 }, threshold: 128, concurrencyLimit: 16, serverNoContextTakeover: false, clientNoContextTakeover: false },
  });
  const attach = (ws: WebSocket) => {
    ws.on('message', (d) => onRaw(ws, d));
    ws.on('close', () => { const c = clientByWs(ws); if (c) drop(c, false); });
    ws.on('error', () => { /* 之后会收到 close */ });
  };
  const banner = () => {
    if (LAG || JITTER || LOSS) log(`模拟网络：往返延迟 ${LAG}ms，抖动 ${JITTER}ms，丢包 ${LOSS * 100}%`);
    if (net.god) log('测试：真人无敌（--god）');
    if (TEST_ULT) log('联网测试：每 20 秒把所有真人的终极充满');
    if (TEST_DOWN) log(`联网测试：每 ${TEST_DOWN} 秒把一个站着的真人打倒`);
    if (TEST_CHAPTERS.length) log(`联网战役测试：第 ${TEST_CHAPTERS.map(i => i + 1).join(', ')} 章，打完一章自动开下一章；同一步卡住 ${STEP_TIMEOUT} 秒时协助`);
    if (TEST_ENEMIES) log(`联网测试：开局后保持场上有 ${TEST_ENEMIES} 个敌人`);
  };
  if (CHILD) {
    // ---- 房间进程：网关分配房间号、交来玩家连接、查询运行情况 ----
    let gotConn = false;
    process.on('message', (m: any, handle: any) => {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'assign' || m.t === 'cfg') { if (m.chat) { chatCfg.on = m.chat.on !== false; chatCfg.filter = Array.isArray(m.chat.filter) ? m.chat.filter.map(String).filter(Boolean).slice(0, 500) : []; } }
      if (m.t === 'assign') { ROOM_CODE = String(m.code); log('分配到房间'); banner(); setTimeout(() => { if (!gotConn) { log('30 秒没人进来，退出'); process.exit(0); } }, 30000); }
      else if (m.t === 'conn' && handle) {
        gotConn = true;
        const req = { headers: m.headers, method: m.method, url: m.url, socket: handle } as unknown as IncomingMessage;
        const meta = { acct: m.acct && typeof m.acct.id === 'string' ? { id: String(m.acct.id), name: String(m.acct.name).slice(0, 12) } : null, ip: String(m.ip || ''), muteUntil: Number(m.acct?.muteUntil) || 0, muteReason: String(m.acct?.muteReason || '') };
        try { wss.handleUpgrade(req, handle, Buffer.from(m.head || '', 'base64'), (ws) => { wsMeta.set(ws, meta); attach(ws); }); } catch (e) { log('接收连接失败：' + e); try { handle.destroy(); } catch { /* 忽略 */ } }
      }
      else if (m.t === 'stats') process.send?.({ t: 'stats', id: m.id, data: stats() });
      else if (m.t === 'brief') process.send?.({ t: 'brief', id: m.id, data: brief() });
      else if (m.t === 'kick' && room) { const c = room.slots[Number(m.slot)]; if (c) kickClient(c, String(m.reason || '你被管理员移出了房间')); }
      else if (m.t === 'kickAcct' && room) { for (const c of clientsOf(room)) if (c.acct?.id === m.id) kickClient(c, String(m.reason || '你被管理员移出了房间')); }
      else if (m.t === 'announce') announce(String(m.text || ''));
      else if (m.t === 'mute' && room) {
        // 禁言：按账号（所有房间都收到）或者按座位（游客）；until = 0 解除
        const until = Number(m.until) || 0, reason = String(m.reason || '');
        for (const c of clientsOf(room)) {
          if (!((m.acctId && c.acct?.id === m.acctId) || (!m.acctId && c.slot === Number(m.slot) && String(m.code) === room.code))) continue;
          c.muteUntil = until; c.muteReason = reason;
          sysTo(c, until > Date.now() ? `你被管理员禁言 ${chatMs(until)}${reason ? '：' + reason : ''}` : '管理员解除了你的禁言');
        }
      }
      else if (m.t === 'reset') resetStats();
      else if (m.t === 'shutdown') { if (room) for (const c of clientsOf(room)) if (room.state === 'game') reportPlay(c); closeRoom(String(m.reason || '服务器关闭')); setTimeout(() => process.exit(0), 500); }
    });
    process.on('disconnect', () => process.exit(0));   // 网关没了：跟着退出
    process.send?.({ t: 'ready', pid: process.pid });
  } else {
    // ---- 单房间模式（--single，调试用）：自己开端口 ----
    const http = createServer(serveHttp);
    http.on('upgrade', (req, sock, head) => {
      if ((req.url || '').split('?')[0] !== '/ws') { sock.destroy(); return; }
      wss.handleUpgrade(req, sock, head, attach);
    });
    http.on('error', (e: any) => { log(e?.code === 'EADDRINUSE' ? `端口 ${PORT} 被占用了：关掉别的服务器，或者用 --port 换一个` : '服务器出错：' + e); process.exit(1); });
    http.listen(PORT, () => {
      log(`联网服务器已启动（单房间模式）：ws://localhost:${PORT}/ws（运行情况：http://localhost:${PORT}/stats）`);
      banner();
      if (existsSync(join(STATIC, 'index.html'))) log(`游戏页面：http://localhost:${PORT}/`);
    });
  }
  loop();
}
