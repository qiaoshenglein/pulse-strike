// 联网客户端（M5b）：连接服务器、大厅、开局；游戏中——
//   本机玩家：先在本地走（预测，没有输入延迟），同时把每一步的指令发给服务器；服务器回报「你第 N 条指令执行完在哪」，
//            和本地记录的位置差超过 5 厘米就从服务器的位置开始重放 N 之后的指令（校正）
//   别的玩家、AI 队友、敌人、电梯：显示「服务器时刻 − 100ms」的状态，在两个快照之间插值
//   敌人：本地也跑同样的 AI（只为了动画、预警、开火节奏），AI 状态每个快照被服务器覆盖；扣血、生成、击毁只听服务器的
import { V3, wrapAngle, rand } from '../core/util';
import { player, game, hooks, ult, buffs } from '../game/state';
import { stepPlayerCmd, makeCmd, type MoveCmd } from '../game/player';
import { actors, chestOf, type Actor } from '../game/actors';
import { RemoteActor, addRemote, clearRemotes } from '../heroes/control/remote';
import { mates, spawnMate, type MateId } from '../allies/mates';
import { enemies, spawnEnemy, killEnemyNet, TYPES } from '../enemies/manager';
import { enemyNet } from '../enemies/registry';
import type { Enemy } from '../enemies/enemy';
import { movers, moverKey, puppetMover } from '../world/movers';
import { currentMap, loadMap } from '../game/maploader';
import { campaign, saveProgress } from '../campaign/state';
import { startChapterNet } from '../campaign/runner';
import { selected, returnToMenu, enterPlay, resetGame } from '../game/flow';
import { buildLocalPose } from '../heroes/control/local';
import { makePose } from '../heroes/anim';
import type { HeroId } from '../heroes/defs';
import type { EnemyId } from '../world/mapdef';
import { net, netHooks } from './state';
import { NET_VERSION, SEND_HZ, RESEND, rd, type C2S, type S2C, type LobbyInfo, type WireCmd, type WireActor, type WireEnemy, type WireMover } from './proto';
import { clock, Interp } from './interp';
import { applyAi } from './aisync';
import { abil, applyEmp, tacticalUp } from '../heroes/abilities';
import { HEROES } from '../heroes/defs';
import { throwGrenade, resurrectFx, barrierPuppet, barrierFollow, domePuppet, beaconPuppet, nanoPuppet, clearGear } from '../heroes/gear';
import { turretPuppet, resetTurret } from '../ultimate/turret';
import { beam, beamPuppet } from '../weapons/beam';
import { ws } from '../weapons/system';
import { WEAPONS } from '../weapons/defs';
import { hurtFx, panOf, volOf } from '../game/player';
import { emit } from '../fx/effects';
import { resetEnemies } from '../enemies/manager';
import { resetOrbs } from '../enemies/common';
import { vmScene } from '../core/render';
import { Sfx } from '../core/audio';
import { castQueue, type HitReport } from './state';
import type { NetEv, WireHit } from './proto';
import { applyCampaignWire, runnerState as R } from '../campaign/runner';
import { showNetLine, dialogueNet } from '../campaign/dialogue';
import { cine, cineNet, playCutscene, skipCutscene } from '../campaign/cutscene';
import { CHAPTERS } from '../campaign/chapters';
import { rescue } from '../allies/mates';
import { $ } from '../core/util';
import { account } from './account';
import { chat, chatReceive, chatHistory, chatReset } from './chat';
import { realNow } from '../core/simclock';

type Hello = Omit<Extract<C2S, { t: 'hello' }>, 't' | 'v'>;
interface Hist { seq: number; w: WireCmd; x: number; y: number; z: number }

/** 客户端状态（界面和测试机器人读取） */
export const nc = {
  ws: null as WebSocket | null, url: '', status: 'idle' as 'idle' | 'connecting' | 'lobby' | 'game' | 'closed',
  slot: -1, token: '', lobby: null as LobbyInfo | null, err: '',
  gid: 0, lastRoom: '', seq: 0, pending: [] as WireCmd[], recent: [] as WireCmd[], lastSend: 0, lastPing: 0,
  hist: [] as Hist[],
  serverMode: '',
  /** 界面刷新回调（大厅变化、连接状态变化） */
  onChange: null as null | (() => void),
};
/** 统计（界面角落的状态栏、联网自动测试的报告） */
export const netStats = {
  t0: 0, bytesIn: 0, bytesOut: 0, msgsIn: 0, msgsOut: 0, snaps: 0, rtt: 0, rttAvg: 0, rttMax: 0, rttN: 0,
  corr: 0, corrMax: 0, corrSum: 0, replayed: 0,
  srvEnemies: 0, localEnemies: 0, mismatch: 0, samples: 0, snapGapMax: 0, lastSnap: 0,
  // 页面卡顿：两次模拟步之间的真实间隔（浏览器主线程被占住时，收到的快照也只能排队等着）
  lastStep: 0, stallMax: 0, stalls: 0,
  // M5c：报告了几次命中、服务器确认了几次击杀、收到几次受伤、发了几次技能（按种类）
  hitsSent: 0, kills: 0, hurts: 0, hurtDmg: 0, casts: {} as Record<string, number>, downs: 0,
  wins: 0, retries: 0, skips: 0,
  quietUntil: 0,   // 刚开局（加载地图）：这之前的卡顿和快照间隔不计入统计
};
const changed = () => nc.onChange?.();

// ---------- 连接 ----------
export function connect(url: string, hello: Hello) {
  disconnect(false);
  nc.status = 'connecting'; nc.url = url; nc.err = ''; changed();
  // 网关按地址里的房间号把连接交给对应的房间进程（M5e）
  const full = url + (url.includes('?') ? '&' : '?') + (hello.create ? 'create=1' : 'room=' + encodeURIComponent(hello.room || ''))
    + (account.token ? '&auth=' + encodeURIComponent(account.token) : '');   // 登录了：网关按令牌认出账号（v9.9）
  nc.lastRoom = hello.create ? '' : String(hello.room || '');
  let ws: WebSocket;
  try { ws = new WebSocket(full); } catch (e) { nc.status = 'closed'; nc.err = '服务器地址不对：' + String((e as Error).message || e); changed(); return; }
  nc.ws = ws;
  ws.onopen = () => { send({ t: 'hello', v: NET_VERSION, ...hello }); };
  ws.onmessage = (ev) => {
    const s = typeof ev.data === 'string' ? ev.data : ''; netStats.bytesIn += s.length; netStats.msgsIn++;
    let m: S2C; try { m = JSON.parse(s); } catch { return; }
    try { onMsg(m); } catch (e) { console.error('[net] 处理消息出错', m.t, e); }
  };
  ws.onclose = () => {
    if (nc.ws !== ws) return;
    nc.ws = null; const was = nc.status; nc.status = 'closed';
    if (!nc.err) nc.err = was === 'connecting' ? '连不上服务器：地址、端口对吗？服务器开着吗？' : '和服务器的连接断开了';
    if (net.role === 'client') endNetGame();
    changed();
  };
  ws.onerror = () => { /* 之后会收到 close */ };
}
export function disconnect(sendLeave = true) {
  const ws = nc.ws; if (!ws) return;
  if (sendLeave && ws.readyState === WebSocket.OPEN) send({ t: 'leave' });
  nc.ws = null; try { ws.close(); } catch { /* 忽略 */ }
  if (net.role === 'client') endNetGame();
  nc.status = 'idle'; nc.lobby = null; nc.slot = -1; chatReset(); changed();
}
export function send(m: C2S) {
  const ws = nc.ws; if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const s = JSON.stringify(m); netStats.bytesOut += s.length; netStats.msgsOut++; ws.send(s);
}
/** 大厅里改设置（英雄、章节、难度） */
export const lobbySet = (o: { hero?: HeroId; chapter?: number; diff?: any; pvp?: boolean; slot?: number }) => send({ t: 'lobby', ...o });
/** 大厅管理（v9.11）：把 from 座位的人挪到空位 to（自己挪自己 / 房主挪机器人，服务器校验） */
export const lobbyMove = (from: number, to: number) => send({ t: 'lobbySlot', from, to });
/** 大厅管理：房主在空位 slot 加一个机器人（占位，没有实际战斗 AI） */
export const lobbyAddBot = (slot: number) => send({ t: 'lobbyAddBot', slot });
/** 大厅管理：房主清空 slot（踢人或移除机器人） */
export const lobbyKick = (slot: number) => send({ t: 'lobbyKick', slot });
export const requestStart = () => send({ t: 'start' });
export const isHost = () => !!nc.lobby?.players.find(p => p.slot === nc.slot)?.host;

function onMsg(m: S2C) {
  switch (m.t) {
    case 'welcome':
      if (chat.room !== m.lobby.room) { chatReset(); chat.room = m.lobby.room; }   // 换了房间：清掉上一个房间的聊天（断线重连回同一个房间就留着）
      nc.lastRoom = m.lobby.room;
      nc.slot = m.slot; chat.mySlot = m.slot; net.mySlot = m.slot; nc.token = m.token; nc.lobby = m.lobby; nc.status = 'lobby';
      // 重连令牌存在这个标签页里（sessionStorage）：刷新页面能回到原来的座位；同一个浏览器开两个标签页是两个不同的玩家
      try { sessionStorage.setItem('pulse-net-token', JSON.stringify({ room: m.lobby.room, token: m.token })); } catch { /* 忽略 */ }
      changed(); break;
    case 'lobby':
      nc.lobby = m.lobby;
      if (m.lobby.state === 'lobby' && net.role === 'client') endNetGame();   // 服务器结束了这一局（章节完成）：回到大厅
      if (nc.status !== 'game') nc.status = 'lobby';
      changed(); break;
    case 'start': beginGame(m); changed(); break;
    case 'snap': if (net.role === 'client') applySnap(m); break;
    case 'mapev': if (net.role === 'client') currentMap.def?.event?.(m.name); break;
    case 'pong': {
      const r = performance.now() - m.c; netStats.rtt = r; netStats.rttN++;
      netStats.rttAvg = netStats.rttN === 1 ? r : netStats.rttAvg * 0.9 + r * 0.1; netStats.rttMax = Math.max(netStats.rttMax, r);
      break;
    }
    case 'feed': hooks.feed(m.html); break;
    case 'chat': chatReceive(m.m); break;
    case 'chatHist': chatHistory(m.l); break;
    case 'notice': if (net.role === 'client' && game.mode !== 'menu') { hooks.wave('系统公告', m.text); hooks.feed('<em style="color:#58f3ff">📢 ' + m.text.replace(/</g, '&lt;') + '</em>'); } else { nc.err = '📢 系统公告：' + m.text; changed(); } break;
    case 'ev': if (net.role === 'client') for (const ev of m.l) onEvent(ev); break;
    case 'err': nc.err = m.msg; if (m.fatal) disconnect(false); changed(); break;
  }
}

// ---------- 开局 / 结束 ----------
const saved = { hero: 'spark' as HeroId, force: false, chapter: 0, diff: campaign.difficulty };
const remoteRecs = new Map<string, { a: RemoteActor; buf: Interp; last: WireActor | null; shotSeen: number | null }>();
/** PVP：服务器每个快照一起发来的实时比分（slot -> 击杀/死亡），断线重连/后进房间的人也能立刻看到 */
const pvpScores = new Map<number, { kills: number; deaths: number }>();
const mateRecs = new Map<string, { buf: Interp; last: WireActor }>();
const enemyRecs = new Map<number, { e: Enemy; buf: Interp; tx: number; ty: number; tz: number; tyaw: number }>();
const moverRecs = new Map<string, { buf: Interp; at: number }>();

function beginGame(m: Extract<S2C, { t: 'start' }>) {
  const me = m.players.find(p => p.slot === nc.slot); if (!me) return;
  if (net.role !== 'client') Object.assign(saved, { hero: selected.hero, force: selected.force, chapter: selected.chapter, diff: campaign.difficulty });
  net.role = 'client'; net.pvp = m.chapter < 0;
  selected.hero = me.hero; selected.force = true;
  if (net.pvp) selected.mode = 'skirmish';
  else { selected.mode = 'campaign'; selected.chapter = m.chapter; campaign.difficulty = m.diff; }
  clearRemotes(); remoteRecs.clear(); mateRecs.clear(); enemyRecs.clear(); moverRecs.clear(); clock.reset();
  for (const p of m.players) {
    if (p.slot === nc.slot) continue;
    const a = new RemoteActor(p.hero, p.slot, p.name); a.slot = p.slot; a.puppet = true; addRemote(a);
    remoteRecs.set('p' + p.slot, { a, buf: new Interp(8, [6]), last: null, shotSeen: null });
  }
  player.name = me.name;
  netHooks.prepCmd = prepCmd; netHooks.afterPlayer = afterPlayer; netHooks.clientPre = clientPre; netHooks.clientPost = clientPost;
  netHooks.reportHit = reportHit; netHooks.actorKey = keyOf;
  dialogueNet.onSkip = requestSkip; cineNet.onSkipKey = () => { requestSkip(); return true; };
  nc.gid = m.gid; winT = 0;
  enemyNet.pre = enemyPre; enemyNet.post = enemyPost;
  hits.length = 0; castQueue.length = 0; postVel.copy(player.vel);
  nc.seq = 0; nc.pending.length = 0; nc.recent.length = 0; nc.hist.length = 0; placed = false;
  Object.assign(netStats, { t0: performance.now(), corr: 0, corrMax: 0, corrSum: 0, replayed: 0, mismatch: 0, samples: 0, snaps: 0, snapGapMax: 0, lastSnap: 0 });
  if (net.pvp) {   // PVP：不走战役的章节/剧情/敌人生成系统，只把地图摆出来
    Sfx.init();
    if (currentMap.id !== 'arena') loadMap('arena');
    resetGame();
    document.body.classList.remove('campaign');
    enterPlay();
  } else startChapterNet(m.chapter);
  for (const ev of m.mapEvents) currentMap.def?.event?.(ev);
  nc.status = 'game';
  netHooks.onRetry?.();   // 联网测试机器人：换章后重置寻路
  // 地图建好了：告诉服务器（所有人都建好之前服务器不开始模拟）；加载期间的卡顿不计入统计
  send({ t: 'ready', gid: m.gid });
  Object.assign(netStats, { lastSnap: 0, lastStep: 0, quietUntil: performance.now() + 2500 });
  console.info(`[net] 开局：第 ${m.chapter + 1} 章，${m.players.length} 人，我是座位 ${nc.slot}（${me.hero}）`);
}
/** 联网对局结束（断线 / 离开）：拆掉联网接口，回到主菜单 */
export function endNetGame() {
  if (net.role !== 'client') return;
  netHooks.prepCmd = null; netHooks.afterPlayer = null; netHooks.clientPre = null; netHooks.clientPost = null;
  netHooks.reportHit = null; netHooks.actorKey = null;
  dialogueNet.onSkip = null; cineNet.onSkipKey = null;
  enemyNet.pre = null; enemyNet.post = null;
  net.role = 'off'; net.pvp = false; net.mySlot = -1; hits.length = 0; castQueue.length = 0;
  player.downed = false; player.spectating = false; document.body.classList.remove('downed', 'spectating');
  clearRemotes(); remoteRecs.clear(); mateRecs.clear(); enemyRecs.clear(); moverRecs.clear(); pvpScores.clear();
  selected.hero = saved.hero; selected.force = saved.force; selected.chapter = saved.chapter; campaign.difficulty = saved.diff;
  if (game.mode !== 'menu') returnToMenu();
  if (nc.status === 'game') nc.status = nc.ws ? 'lobby' : 'closed';
}

// ---------- 本机玩家：指令、预测、校正 ----------
const _cmd = makeCmd();
/** 指令解码（校正重放用）：带移动修正。附加段：[11 种类, 12~14 技能速度, 15 标记位（1 无重力 2 改过速度 4 外力推动）, 16~18 改成的速度, 19~20 外力] */
const decode = (w: WireCmd, c: MoveCmd) => {
  c.mx = w[2]; c.my = w[3]; c.jump = !!w[4]; c.yaw = w[5]; c.pitch = w[6]; c.use = !!w[7]; c.ads = !!w[8]; c.scoped = !!w[9]; c.fire = false;
  c.sm = w[10] ?? 1; c.ck = w[11] ?? 0; c.cvx = w[12] ?? 0; c.cvy = w[13] ?? 0; c.cvz = w[14] ?? 0;
  const f = w[15] ?? 0; c.ng = !!(f & 1); c.ov = !!(f & 2); c.pu = !!(f & 4);
  c.ovx = w[16] ?? 0; c.ovy = w[17] ?? 0; c.ovz = w[18] ?? 0; c.pvx = w[19] ?? 0; c.pvz = w[20] ?? 0;
  return c;
};
/** 上一步走完后的速度：这一步开始前速度变了，说明是技能改的（冲刺结束、钩索到达…），要告诉服务器 */
const postVel = new V3();
/** 指令在本地执行之前先量化（和发给服务器的数值完全一样，两边才能算出同样的结果）；返回这一步用的 dt */
function prepCmd(c: MoveCmd, dt: number) {
  c.mx = rd(c.mx); c.my = rd(c.my); c.yaw = rd(c.yaw, 1e4); c.pitch = rd(c.pitch, 1e4);
  player.yaw = c.yaw; player.pitch = c.pitch;   // 移动用的是身体朝向：一起量化（差别不到 0.01°）
  c.sm = rd(c.sm, 1000); c.cvx = rd(c.cvx, 1000); c.cvy = rd(c.cvy, 1000); c.cvz = rd(c.cvz, 1000);
  if (player.ctl.kind) { player.ctl.v.set(c.cvx, c.cvy, c.cvz); player.speedMul = c.sm; } else player.speedMul = c.sm;
  if (c.pu) { c.pvx = rd(c.pvx, 1000); c.pvz = rd(c.pvz, 1000); }
  if (player.vel.distanceToSquared(postVel) > 1e-8) {
    c.ov = true; c.ovx = rd(player.vel.x, 1000); c.ovy = rd(player.vel.y, 1000); c.ovz = rd(player.vel.z, 1000);
    player.vel.set(c.ovx, c.ovy, c.ovz);
  } else c.ov = false;
  return rd(dt, 1e4);
}
function afterPlayer(c: MoveCmd, dt: number) {
  const seq = ++nc.seq;
  const w: WireCmd = [seq, dt, c.mx, c.my, c.jump ? 1 : 0, c.yaw, c.pitch, c.use ? 1 : 0, c.ads ? 1 : 0, c.scoped ? 1 : 0, c.sm];
  if (c.ck || c.ov || c.pu) w.push(c.ck, c.cvx, c.cvy, c.cvz, (c.ng ? 1 : 0) | (c.ov ? 2 : 0) | (c.pu ? 4 : 0), c.ovx, c.ovy, c.ovz, c.pvx, c.pvz);
  nc.pending.push(w);
  nc.hist.push({ seq, w, x: player.pos.x, y: player.pos.y, z: player.pos.z });
  if (nc.hist.length > 400) nc.hist.shift();
  postVel.copy(player.vel);
}
/**
 * 校正：服务器执行完第 ack 条指令后我在 s 的位置；和本地当时记下的位置比，差超过 5 厘米就从服务器的位置重放后面的指令
 * force（开局后的第一个快照）：不比较、不计入校正次数，直接站到服务器给的位置 —— 服务器和客户端的出生点不一样（服务器把远端玩家放在房主旁边）
 */
function reconcile(ack: number, s: WireActor, force = false) {
  const H = nc.hist;
  if (force) { while (H.length && H[0].seq <= ack) H.shift(); }
  else {
    while (H.length && H[0].seq < ack) H.shift();
    if (!H.length || H[0].seq !== ack) return;
    const h = H.shift()!;
    // 站在移动的电梯上：高度由电梯决定（两边都贴在甲板上），只比水平位置，容差 20 厘米；
    // 只差高度时不校正（客户端的电梯是外推的，和服务器执行那一刻的高度总会差几厘米到几十厘米）
    riding = movers.some(mv => mv.riding && mv.delta.lengthSq() > 1e-8);
    const err = riding ? Math.hypot(h.x - s[1], h.z - s[3]) : Math.hypot(h.x - s[1], h.y - s[2], h.z - s[3]);
    if (err <= (riding ? 0.2 : 0.05)) return;
    netStats.corr++; netStats.corrSum += err; netStats.corrMax = Math.max(netStats.corrMax, err);
  }
  const yaw = player.yaw, pitch = player.pitch;
  // 电梯上：只校正水平位置，高度和竖直速度保留本地的（站在本地的甲板上）
  if (riding && !force) { player.pos.x = s[1]; player.pos.z = s[3]; player.vel.x = s[4]; player.vel.z = s[6]; }
  else { player.pos.set(s[1], s[2], s[3]); player.vel.set(s[4], s[5], s[6]); player.onGround = !!(s[9] & 1); }
  for (const e of H) {   // 从服务器的位置开始，把服务器还没执行到的指令重放一遍
    decode(e.w, _cmd); player.yaw = _cmd.yaw; player.pitch = _cmd.pitch;
    stepPlayerCmd(_cmd, e.w[1], true);
    e.x = player.pos.x; e.y = player.pos.y; e.z = player.pos.z; if (!force) netStats.replayed++;
  }
  player.yaw = yaw; player.pitch = pitch; postVel.copy(player.vel);
}
let placed = false, riding = false;

// ---------- 快照 ----------
function applySnap(m: Extract<S2C, { t: 'snap' }>) {
  const now = performance.now();
  clock.sample(m.st, now); netStats.snaps++;
  if (netStats.lastSnap && now > netStats.quietUntil) netStats.snapGapMax = Math.max(netStats.snapGapMax, now - netStats.lastSnap);
  netStats.lastSnap = now; nc.serverMode = m.mode;
  const seenMates = new Set<string>(), seenP = new Set<string>();
  for (const s of m.a) {
    const key = s[0];
    if (key === 'p' + nc.slot) { applyMe(s); reconcile(m.ack, s, !placed); placed = true; continue; }
    if (key[0] === 'p') {
      const r = remoteRecs.get(key); if (!r) continue;
      seenP.add(key);
      r.buf.push(m.st, s.slice(1, 9) as number[]);
      const dn = !!(s[9] & 2), sp = !!(s[9] & 4), was = r.last;
      if (was && dn && !(was[9] & 2)) hooks.feed(`<em style="color:#ff8a7a">${r.a.name}</em> 倒下了 · 靠近按住 E 扶起`);
      r.last = s; r.a.tempArmor = s[20] ?? 0; r.a.reviveP = s[21] ?? 0; r.a.rescueP = 0; r.a.downT = s[22] ?? 0;
      void sp; continue;
    }
    if (key.startsWith('m:')) {
      seenMates.add(key);
      let r = mateRecs.get(key);
      const id = key.slice(2) as MateId;
      if (!mates.some(x => x.active && x.hero === id)) spawnMate(id, new V3(s[1], s[2], s[3]), s[7]);
      if (!r) { r = { buf: new Interp(8, [6]), last: s }; mateRecs.set(key, r); }
      r.buf.push(m.st, s.slice(1, 9) as number[]); r.last = s;
      const mt = mates.find(x => x.active && x.hero === id); if (mt) { mt.tempArmor = s[20] ?? 0; mt.revive = (s[21] ?? 0) * 1.5; mt.downT = s[22] ?? 0; }
    }
  }
  // 快照里没有的真人（掉线了，英雄交给了 AI）：先藏起来；回来了再显示
  for (const [k, r] of remoteRecs) {
    const on = seenP.has(k);
    if (!on && r.a.active) { r.a.active = false; r.a.av.show(false); r.buf.clear(); }
    else if (on && !r.a.active) r.a.active = true;
  }
  for (let i = mates.length - 1; i >= 0; i--) { const x = mates[i]; if (!seenMates.has('m:' + x.hero)) { x.remove(); mates.splice(i, 1); mateRecs.delete('m:' + x.hero); } }
  // 敌人：快照里有、本地没有 → 生成；本地有、快照里没有 → 解体
  const seen = new Set<number>();
  for (const s of m.e) {
    const [nid, type, x, y, z, yaw, vx, vz, hp, mhp, stun, hidden, ai, marked] = s as WireEnemy;
    seen.add(nid);
    let r = enemyRecs.get(nid);
    if (!r || r.e.nid !== nid || (!r.e.alive && !r.e.dying)) {
      if (!TYPES[type as EnemyId]) continue;
      net.applying = true;
      const e = spawnEnemy(type as EnemyId, new V3(x, y, z));
      net.applying = false;
      e.nid = nid; e.yaw = yaw;
      r = { e, buf: new Interp(6, [3]), tx: x, ty: y, tz: z, tyaw: yaw }; enemyRecs.set(nid, r);
    }
    const e = r.e; if (!e.alive) continue;
    r.buf.push(m.st, [x, y, z, yaw, vx, vz]);
    e.hp = hp; e.maxHp = mhp; e.stunT = stun; e.hidden = !!hidden; e.markedUntil = marked ? now + marked * 1000 : 0;
    if (ai) applyAi(e.ai, ai, findActor);
  }
  for (const [nid, r] of enemyRecs) if (!seen.has(nid)) { if (r.e.nid === nid) killEnemyNet(r.e); enemyRecs.delete(nid); }
  // 保险：本地还活着、但服务器不认识的敌人（不应该出现）直接收掉
  let local = 0;
  for (const e of enemies) if (e.alive) { if (!enemyRecs.has(e.nid)) killEnemyNet(e); else local++; }
  netStats.srvEnemies = m.e.length; netStats.localEnemies = local; netStats.samples++; if (local !== m.e.length) netStats.mismatch++;
  // 电梯
  for (const s of m.m) {
    const [key, x, y, z, at] = s as WireMover;
    let r = moverRecs.get(key); if (!r) { r = { buf: new Interp(3), at }; moverRecs.set(key, r); }
    r.buf.push(m.st, [x, y, z]); r.at = at;
  }
  // 终极充能、屏障能量（服务器结算）
  if (m.me) {
    // 刚放了终极、服务器还没处理到：先别用服务器的旧值覆盖（否则充能会闪回满格，还能再按一次）
    if (now > ultHold) { ult.charge = m.me.u; abil.ultT = m.me.ut; }
    abil.energy = m.me.en;
    if (m.me.br > 0 && abil.brokenT <= 0 && abil.tacHeld) { abil.brokenT = m.me.br; tacticalUp(); hooks.feed('<em style="color:#ff8a5a">屏障被打碎</em>'); }
    abil.brokenT = m.me.br;
  }
  applyGear(m.g || {}, now);
  applyCampaignWire(m.cp ?? undefined);
  if (m.pvp) { pvpScores.clear(); for (const [slot, kills, deaths] of m.pvp) pvpScores.set(slot, { kills, deaths }); }
}
/** 自己：生命、护甲、倒地 / 观战（移动预测要知道：倒地时原地不动，和服务器一样） */
function applyMe(s: WireActor) {
  player.hp = s[10]; player.maxHp = s[11]; player.tempArmor = s[20] ?? 0;
  player.reviveP = s[21] ?? 0; player.rescueP = 0; player.downT = s[22] ?? 0; rescue.p = 0; rescue.by = null;
  const dn = !!(s[9] & 2), sp = !!(s[9] & 4);
  if (dn !== player.downed) {
    player.downed = dn; document.body.classList.toggle('downed', dn);
    if (dn) { ws.firing = false; ws.ads = false; netStats.downs++; hooks.callout('playerDown'); } else { hooks.callout('revived'); }
    hooks.refreshHud();
  }
  if (sp !== player.spectating) {
    player.spectating = sp; document.body.classList.toggle('spectating', sp); vmScene.visible = !sp;
    if (sp) { ws.firing = false; ws.ads = false; hooks.feed('<em style="color:#ff8a7a">你已阵亡</em> · 观战中，到下一个存档点复活'); }
    else hooks.feed('<em style="color:#9dff6a">✔ 你已复活</em>');
    hooks.refreshHud();
  }
}
/** 技能物件：自己是铁砧时屏障由本地举（不等服务器）；其余全部照快照摆 */
let beamFrom: Actor | null = null, beamTo: { a: Actor | null; e: Enemy | null; heal: boolean } | null = null;
function applyGear(g: import('./proto').Gear, now: number) {
  if (abil.hero.id !== 'anvil') barrierPuppet(g.bar);
  domePuppet(g.dome); beaconPuppet(g.bea);
  nanoPuppet(g.nano ? findActor(g.nano[0]) : null, g.nano ? g.nano[1] : 0);
  turretPuppet(g.tur);
  buffs.weakUntil = g.wk ? now + g.wk * 1000 : 0; if (g.wk) buffs.weakMul = HEROES.raven.ult.weakMul;
  // 光束：别人（远端白鹭）的，自己画；自己的本地已经在画
  beamFrom = null; beamTo = null;
  if (g.beam && g.beam[0] !== 'p' + nc.slot) {
    const from = findActor(g.beam[0]);
    if (from) { beamFrom = from; beamTo = g.beam[1] === 'a' ? { a: findActor(String(g.beam[2])), e: null, heal: true } : { a: null, e: enemyRecs.get(Number(g.beam[2]))?.e ?? null, heal: false }; }
  }
  if (!beamFrom && abil.hero.id !== 'egret') beamPuppet(null);
}
/** 服务器的即时事件 */
function onEvent(ev: NetEv) {
  switch (ev.k) {
    case 'nade': {
      if (ev.by === 'p' + nc.slot) return;   // 自己扔的：本地已经扔过了
      const t = HEROES.spark.tactical;
      throwGrenade(new V3(...ev.from as [number, number, number]), new V3(...ev.v as [number, number, number]), ev.fuse, (p) => applyEmp(p, t.radius, t.stun, t.shieldOff, t.dmg, 'ally'));
      return;
    }
    case 'res': resurrectFx(new V3(...ev.at as [number, number, number]), ev.r); return;
    case 'kill': {
      const mine = ev.by === 'p' + nc.slot;
      if (mine) { netStats.kills++; game.kills++; hooks.hitMarker(ev.crit, true); Sfx.play('kill'); hooks.feed(`你 ${ev.crit ? '<em>✦ 暴击</em>' : '▸'} ${ev.name}`); }
      else {
        const who = ev.by === 'turret' ? '<em style="color:#58f3ff">炮台</em>' : ev.by === 'ally' ? '<em style="color:#4ee6c8">队友</em>' : `<em style="color:#cfe8ff">${findActor(ev.by)?.name ?? '队友'}</em>`;
        hooks.feed(`${who} ${ev.crit ? '<em>✦ 暴击</em>' : '▸'} ${ev.name}`);
      }
      hooks.refreshHud();
      return;
    }
    case 'hurt': if (ev.key === 'p' + nc.slot) { netStats.hurts++; netStats.hurtDmg += ev.dmg; game.dmgTaken += ev.dmg; hurtFx(ev.dmg, { x: ev.fx, z: ev.fz }); } return;
    case 'fail': overlay('任务<span>失败</span>', 'MISSION FAILED', '3 秒后从存档点继续'); return;
    case 'line': showNetLine({ who: ev.who, text: ev.text }, ev.u); return;
    case 'cine': if (!cine.active) playCutscene(ev.shots); return;
    case 'cineEnd': if (cine.active) skipCutscene(); return;
    case 'banner': hooks.wave(ev.t, ev.s); return;
    case 'win': {
      // 章节完成：本地进度解锁下一章（难度用自己原来的设置保存），显示结算；下一章由服务器开始
      campaign.unlocked = Math.max(campaign.unlocked, Math.min(CHAPTERS.length, ev.ch + 2));
      const d = campaign.difficulty; campaign.difficulty = saved.diff; saveProgress(); campaign.difficulty = d;
      const ch = CHAPTERS[ev.ch];
      const res = `用时 <b>${Math.floor(ev.secs / 60)}:${String(ev.secs % 60).padStart(2, '0')}</b> 全队击毁 <b>${ev.kills}</b> 读档 <b>${ev.deaths}</b> 次<br>`
        + (ev.next >= 0 ? `<span style="opacity:.85">下一章《${CHAPTERS[ev.next].title}》<b id="netNextT">${ev.wait}</b> 秒后开始</span>` : ev.last ? '<span style="display:block;margin-top:10px;letter-spacing:3px;color:#58f3ff">《零点协议》· 完</span><span style="opacity:.75">感谢游玩 · 稍后回到房间大厅</span>' : '<span style="opacity:.8">稍后回到房间大厅</span>');
      overlay(`${ch.sub}<span> 完成</span>`, ch.title, res);
      winT = ev.next >= 0 ? performance.now() + ev.wait * 1000 : 0; netStats.wins++;
      return;
    }
    case 'retry': {
      // 全灭读档：本地的敌人、敌方弹体、技能物件全部清掉（马上会按服务器的快照重新生成）
      resetEnemies(); resetOrbs(); resetTurret(); clearGear(); enemyRecs.clear();
      ws.firing = false; placed = false; netStats.retries++;
      enterPlay();
      hooks.wave?.('从存档点继续', R.ch?.steps[R.i]?.text ?? '');
      netHooks.onRetry?.();
      return;
    }
    case 'pvpKill': {
      // PVP：一次击杀的文字战报（复用现有的 feed() 文字通道，不新建计分板 UI）
      const self = ev.killer === 'p' + nc.slot, selfDied = ev.victim === 'p' + nc.slot;
      if (self) hooks.feed(`<em style="color:#9dff6a">你</em> ▸ ${ev.victimName}`);
      else if (selfDied) hooks.feed(`${ev.killerName || '环境'} ▸ <em style="color:#ff8a7a">你</em>`);
      else hooks.feed(`${ev.killerName || '环境'} ▸ ${ev.victimName}`);
      hooks.refreshHud();
      return;
    }
    case 'pvpEnd': {
      // PVP：比赛结束，复用结算面板显示排名比分；回到大厅由服务器的 lobby 消息驱动
      overlay('PVP 对战<span> 结束</span>', '比赛结束', ev.text + '<br><span style="opacity:.8">稍后回到房间大厅</span>');
      winT = 0;
      return;
    }
  }
}
/** 本地角色 → 联网键 */
function keyOf(a: Actor): string {
  if (a === (player as unknown as Actor)) return 'p' + nc.slot;
  for (const [k, r] of remoteRecs) if (r.a === (a as unknown)) return k;
  if (a.kind === 'ai') return 'm:' + a.hero;
  return '';
}
// ---------- 命中报告 ----------
const hits: WireHit[] = [];
const r3 = (v: { x: number; y: number; z: number }) => [rd(v.x), rd(v.y), rd(v.z)];
function reportHit(h: HitReport) {
  if (hits.length > 200) return;
  hits.push([h.w, h.nid, (h.head ? 1 : 0) | (h.shield ? 2 : 0) | (h.rocket ? 4 : 0), rd(h.mul), rd(h.dist), rd(h.charge), ...r3(h.o), ...r3(h.p)]);
  netStats.hitsSent++;
}
/** 服务器快照里的角色键 → 本地角色 */
function findActor(key: string): Actor | null {
  if (key === 'p' + nc.slot) return player as unknown as Actor;
  if (key[0] === 'p') return remoteRecs.get(key)?.a ?? null;
  if (key.startsWith('m:')) return (mates.find(m => m.active && m.hero === key.slice(2)) as unknown as Actor) ?? null;
  return null;
}

// ---------- 每步 ----------
let frameRT = 0;
const tmp: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
function clientPre(dt: number) {
  const rn = realNow(); if (netStats.lastStep && performance.now() > netStats.quietUntil) { const g = rn - netStats.lastStep; netStats.stallMax = Math.max(netStats.stallMax, g); if (g > 250) netStats.stalls++; } netStats.lastStep = rn;
  frameRT = clock.renderT();
  // 电梯 / 移动平台：放在「服务器执行我这一步指令时」它会在的位置（现在 + 往返延迟，外推），
  // 站在上面的本机玩家才和服务器算的一样；同时记下 100ms 前（插值显示时刻）的位置，给站在上面的别人做修正
  const ahead = performance.now() + clock.off + Math.max(netStats.rttAvg, 5) + 45;
  liftOff.length = 0;
  for (const mv of movers) {
    const r = moverRecs.get(moverKey(mv)); if (!r || r.buf.empty) continue;
    r.buf.get(frameRT, tmp); const ix = tmp[0], iy = tmp[1], iz = tmp[2];
    r.buf.extrap(ahead, tmp, 0.4);
    puppetMover(mv, tmp[0], tmp[1], tmp[2], r.at, dt);
    if (Math.abs(tmp[1] - iy) > 1e-3 || Math.abs(tmp[0] - ix) > 1e-3 || Math.abs(tmp[2] - iz) > 1e-3) liftOff.push({ m: mv, top: iy, dx: tmp[0] - ix, dy: tmp[1] - iy, dz: tmp[2] - iz });
  }
}
/** 移动中的平台：插值显示时刻和预测时刻的位置差（站在上面的别人 / 队友按插值显示，要加上这个差才不会陷进平台） */
const liftOff: { m: import('../world/movers').Mover; top: number; dx: number; dy: number; dz: number }[] = [];
function onLift(p: { x: number; y: number; z: number }) {
  for (const L of liftOff) if (Math.abs(p.y - L.top) < 0.4 && p.x > L.m.c.min.x - L.dx - 0.2 && p.x < L.m.c.max.x - L.dx + 0.2 && p.z > L.m.c.min.z - L.dz - 0.2 && p.z < L.m.c.max.z - L.dz + 0.2) { p.x += L.dx; p.y += L.dy; p.z += L.dz; return; }
}
function enemyPre(e: Enemy) {
  const r = enemyRecs.get(e.nid); if (!r || r.e !== e || r.buf.empty) return;
  const over = Math.min(r.buf.get(frameRT, tmp), 0.25);   // 快照晚到：按速度往前推最多 0.25 秒
  r.tx = tmp[0] + tmp[4] * over; r.ty = tmp[1]; r.tz = tmp[2] + tmp[5] * over; r.tyaw = tmp[3];
  e.pos.set(r.tx, r.ty, r.tz); e.yaw = r.tyaw; e.vel.set(tmp[4], 0, tmp[5]);
}
function enemyPost(e: Enemy) {
  const r = enemyRecs.get(e.nid); if (!r || r.e !== e || r.buf.empty) return;
  const dx = r.tx - e.pos.x, dy = r.ty - e.pos.y, dz = r.tz - e.pos.z, dyaw = wrapAngle(r.tyaw - e.yaw);
  e.pos.set(r.tx, r.ty, r.tz); e.g.position.x += dx; e.g.position.y += dy; e.g.position.z += dz;
  e.yaw = r.tyaw; e.g.rotation.y += dyaw;
}
const look = makePose();
const ULTS = new Set(['turret', 'dome', 'analyze', 'res']);
let ultHold = 0;
const _bf = new V3(), _bt = new V3();
const _rmz = new V3(), _rfwd = new V3(), _rburst = new V3();
/**
 * 远端玩家(别人)开枪的视觉/听觉反馈:远端角色只靠快照摆姿势，自己这边没有任何代码在"决定"
 * 他开枪，所以第三人称的枪口火焰、开枪音效都要靠这里补——检测到开火计数变化就在枪口补一个
 * 粒子爆闪 + 按距离/方位播放的 3D 音效，和 AI 队友开枪时（allies/mates.ts 的 shoot()）效果一致。
 */
function remoteMuzzleFx(a: RemoteActor) {
  const def = WEAPONS.find(w => w.model === a.look.weapon); if (!def) return;
  a.av.muzzleWorld(_rmz);
  _rfwd.set(-Math.sin(a.yaw), 0, -Math.cos(a.yaw));   // 玩家朝向约定：yaw = 0 朝 -Z
  emit(_rmz, _rburst.copy(_rfwd).multiplyScalar(2 + rand() * 2), 0.12, def.flashSize * 0.8, 0, [def.tracer[0] * 0.6, def.tracer[1] * 0.6, def.tracer[2] * 0.6]);
  Sfx.play(def.sound, panOf(a.pos), volOf(a.pos));
}
function clientPost(dt: number) {
  // 别的玩家
  for (const r of remoteRecs.values()) {
    const a = r.a, s = r.last; if (!s || r.buf.empty || !a.active) continue;
    const over = Math.min(r.buf.get(frameRT, tmp), 0.25);
    a.pos.set(tmp[0] + tmp[3] * over, tmp[1], tmp[2] + tmp[5] * over); a.vel.set(tmp[3], tmp[4], tmp[5]);
    onLift(a.pos);
    a.yaw = tmp[6]; a.pitch = tmp[7];
    a.onGround = !!(s[9] & 1); a.downed = !!(s[9] & 2); a.spectating = !!(s[9] & 4); a.hp = s[10]; a.maxHp = s[11];
    const L = a.look; L.weapon = s[12]; L.ads = s[13]; L.reload = s[14]; L.swap = s[15];
    if (r.shotSeen === null) r.shotSeen = s[16];   // 第一次看到这个人：先记住基线，不补放一次"幻影开枪"
    else if (s[16] !== r.shotSeen) { r.shotSeen = s[16]; if (!a.downed && !a.spectating) remoteMuzzleFx(a); }
    L.shot = s[16]; L.act = s[17]; L.actT = s[18]; L.low = s[19];
  }
  // AI 队友
  for (const mt of mates) {
    const r = mateRecs.get('m:' + mt.hero); if (!mt.active || !r || r.buf.empty) continue;
    const s = r.last; r.buf.get(frameRT, tmp);
    mt.pos.set(tmp[0], tmp[1], tmp[2]); mt.vel.set(tmp[3], tmp[4], tmp[5]); mt.yaw = tmp[6];
    onLift(mt.pos);
    mt.down = !!(s[9] & 2); mt.hp = s[10];
    const P = mt.av.pose;
    P.pos.copy(mt.pos); P.vel.copy(mt.vel); P.yaw = mt.yaw; P.pitch = tmp[7]; P.onGround = true; P.landV = 0;
    P.weapon = s[12]; P.ads = s[13]; P.reload = s[14]; P.swap = s[15]; P.shot = s[16]; P.act = s[17]; P.actT = s[18]; P.low = s[19];
    mt.av.update(dt);
  }
  // 举着屏障的远端铁砧：屏障跟着他插值后的位置走
  for (const r of remoteRecs.values()) if (r.a.hero === 'anvil' && r.last && r.last[17] === 'shield') barrierFollow(r.a.pos, r.a.yaw);
  // 远端白鹭的光束
  if (beamFrom && beamTo) {
    const from = (beamFrom as any).av?.muzzleWorld?.(_bf) ?? _bf.set(beamFrom.pos.x, beamFrom.pos.y + 1.3, beamFrom.pos.z);
    const to = beamTo.a ? chestOf(beamTo.a, _bt) : beamTo.e && beamTo.e.alive ? beamTo.e.aimPoint(_bt) : null;
    beamPuppet(to ? from : null, to ?? undefined, beamTo.heal);
  }
  // 发输入（每秒最多 30 批；每批额外带上最近 2 条已经发过的，丢包时服务器也能补上）+ 这期间的命中、技能施放、光束状态
  const now = performance.now();
  if ((nc.pending.length || hits.length || castQueue.length) && now - nc.lastSend >= 1000 / SEND_HZ - 1) {
    buildLocalPose(look);
    const m: Extract<C2S, { t: 'in' }> = { t: 'in', gid: nc.gid, f: [...nc.recent, ...nc.pending], look: { w: look.weapon, ad: rd(look.ads), rl: rd(look.reload), sw: rd(look.swap), sh: look.shot, act: look.act, at: rd(look.actT), lo: rd(look.low) } };
    if (hits.length) { m.h = hits.splice(0); }
    if (castQueue.length) { m.c = castQueue.splice(0); for (const c of m.c) { netStats.casts[c.k] = (netStats.casts[c.k] || 0) + 1; if (ULTS.has(c.k)) ultHold = now + Math.max(600, netStats.rtt * 3); } }
    if (abil.hero.id === 'egret') m.bm = beam.target ? [keyOf(beam.target), 0] : beam.enemyRef ? ['', beam.enemyRef.nid] : ['', 0];
    send(m);
    nc.recent = nc.pending.slice(-RESEND); nc.pending = []; nc.lastSend = now;
  }
  if (now - nc.lastPing > 1000) { nc.lastPing = now; send({ t: 'ping', c: now, r: Math.round(netStats.rttAvg) }); }
}

/** 联网自动测试：开始正式计时，清掉开局阶段（加载地图时消息积压）的统计 */
export function resetNetStats() {
  Object.assign(netStats, { t0: performance.now(), bytesIn: 0, bytesOut: 0, msgsIn: 0, msgsOut: 0, snaps: 0, rttMax: 0, snapGapMax: 0, corr: 0, corrMax: 0, corrSum: 0, replayed: 0, mismatch: 0, samples: 0, lastSnap: 0, lastStep: 0, stallMax: 0, stalls: 0 });
}
/** 调试：本地看到的敌人 [编号, x, z, AI 状态]（联网自动测试拿来和服务器比） */
export function enemyViews() {
  const out: [number, number, number, string][] = [];
  for (const [nid, r] of enemyRecs) if (r.e.alive && r.e.nid === nid) out.push([nid, rd(r.e.pos.x), rd(r.e.pos.z), String(r.e.ai.state ?? r.e.ai.st ?? '')]);
  return out;
}
/** 调试：当前看到的其他玩家位置（联网自动测试用来比对） */
export function remoteViews() {
  const out: Record<string, number[]> = {};
  for (const [k, r] of remoteRecs) if (r.a.active) out[k] = [rd(r.a.pos.x), rd(r.a.pos.y), rd(r.a.pos.z)];
  return out;
}
export const actorCount = () => actors.length;
/** 战绩板(Tab / 暂停下显示)：每个人的名字、英雄、是否房主/在线，PVP 下再加击杀死亡，按击杀数排好序 */
export interface ScoreRow { slot: number; name: string; hero: HeroId; host: boolean; conn: boolean; me: boolean; hp: number; maxHp: number; kills: number; deaths: number }
export function scoreboardRows(): ScoreRow[] {
  const L = nc.lobby; if (!L) return [];
  const rows = L.players.map((p): ScoreRow => {
    const hp = p.slot === nc.slot ? player.hp : remoteRecs.get('p' + p.slot)?.a.hp ?? 0;
    const maxHp = p.slot === nc.slot ? player.maxHp : remoteRecs.get('p' + p.slot)?.a.maxHp ?? 0;
    const sc = pvpScores.get(p.slot);
    return { slot: p.slot, name: p.name, hero: p.hero, host: p.host, conn: p.conn, me: p.slot === nc.slot, hp, maxHp, kills: sc?.kills ?? 0, deaths: sc?.deaths ?? 0 };
  });
  return net.pvp ? rows.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths) : rows;
}

// ---------- M5d：跳过、结算界面 ----------
let skipT = 0, winT = 0;
/** 按了跳过：告诉服务器（最多每 0.3 秒一次）。房主的跳过对所有人生效；其他人只跳过自己屏幕上的字幕（过场要所有人都按） */
function requestSkip() { const n = performance.now(); if (n - skipT < 300) return; skipT = n; netStats.skips++; send({ t: 'skip' }); }
export const netSkip = requestSkip;
/** 客户端的结算 / 失败面板：只有「返回菜单」（会离开房间）；下一章 / 读档由服务器开始 */
function overlay(title: string, sub: string, res: string) {
  game.mode = 'over'; ws.firing = false; ws.ads = false; document.body.classList.remove('playing');
  if (document.pointerLockElement) document.exitPointerLock();
  $('overTitle').innerHTML = title; $('overSub').textContent = sub; $('overRes').innerHTML = res;
  for (const b of ['againBtn', 'retryBtn', 'nextBtn']) $(b).style.display = 'none';
  $('menuBtn').style.display = ''; $('menuBtn').textContent = '离开房间';
  $('over').classList.add('on');
}
/** 结算面板上的倒计时（ui.ts 每 0.25 秒调用） */
export function tickOverlay() { if (!winT) return; const el = document.getElementById('netNextT'); if (el) el.textContent = String(Math.max(0, Math.ceil((winT - performance.now()) / 1000))); }

// ---------- 聊天（v9.10） ----------
chat.send = (text: string) => send({ t: 'chat', text });
chat.inRoom = () => !!nc.ws && !!nc.lobby && (nc.status === 'lobby' || nc.status === 'game');
