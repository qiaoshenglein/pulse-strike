// 联网客户端（M5b）：连接服务器、大厅、开局；游戏中——
//   本机玩家：先在本地走（预测，没有输入延迟），同时把每一步的指令发给服务器；服务器回报「你第 N 条指令执行完在哪」，
//            和本地记录的位置差超过 5 厘米就从服务器的位置开始重放 N 之后的指令（校正）
//   别的玩家、AI 队友、敌人、电梯：显示「服务器时刻 − 100ms」的状态，在两个快照之间插值
//   敌人：本地也跑同样的 AI（只为了动画、预警、开火节奏），AI 状态每个快照被服务器覆盖；扣血、生成、击毁只听服务器的
import { V3, wrapAngle } from '../core/util';
import { player, game, hooks, ult, buffs } from '../game/state';
import { stepPlayerCmd, makeCmd, type MoveCmd } from '../game/player';
import { actors, chestOf, type Actor } from '../game/actors';
import { RemoteActor, addRemote, clearRemotes } from '../heroes/control/remote';
import { mates, spawnMate, type MateId } from '../allies/mates';
import { enemies, spawnEnemy, killEnemyNet, TYPES } from '../enemies/manager';
import { enemyNet } from '../enemies/registry';
import type { Enemy } from '../enemies/enemy';
import { movers, moverKey, puppetMover } from '../world/movers';
import { currentMap } from '../game/maploader';
import { campaign } from '../campaign/state';
import { startChapterNet } from '../campaign/runner';
import { selected, returnToMenu } from '../game/flow';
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
import { hurtFx } from '../game/player';
import { resetEnemies } from '../enemies/manager';
import { resetOrbs } from '../enemies/common';
import { vmScene } from '../core/render';
import { Sfx } from '../core/audio';
import { castQueue, type HitReport } from './state';
import type { NetEv, WireHit } from './proto';
import { realNow } from '../core/simclock';

type Hello = Omit<Extract<C2S, { t: 'hello' }>, 't' | 'v'>;
interface Hist { seq: number; w: WireCmd; x: number; y: number; z: number }

/** 客户端状态（界面和测试机器人读取） */
export const nc = {
  ws: null as WebSocket | null, url: '', status: 'idle' as 'idle' | 'connecting' | 'lobby' | 'game' | 'closed',
  slot: -1, token: '', lobby: null as LobbyInfo | null, err: '',
  seq: 0, pending: [] as WireCmd[], recent: [] as WireCmd[], lastSend: 0, lastPing: 0,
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
};
const changed = () => nc.onChange?.();

// ---------- 连接 ----------
export function connect(url: string, hello: Hello) {
  disconnect(false);
  nc.status = 'connecting'; nc.url = url; nc.err = ''; changed();
  let ws: WebSocket;
  try { ws = new WebSocket(url); } catch (e) { nc.status = 'closed'; nc.err = '服务器地址不对：' + String((e as Error).message || e); changed(); return; }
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
  nc.status = 'idle'; nc.lobby = null; nc.slot = -1; changed();
}
export function send(m: C2S) {
  const ws = nc.ws; if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const s = JSON.stringify(m); netStats.bytesOut += s.length; netStats.msgsOut++; ws.send(s);
}
/** 大厅里改设置（英雄、章节、难度） */
export const lobbySet = (o: { hero?: HeroId; chapter?: number; diff?: any }) => send({ t: 'lobby', ...o });
export const requestStart = () => send({ t: 'start' });
export const isHost = () => !!nc.lobby?.players.find(p => p.slot === nc.slot)?.host;

function onMsg(m: S2C) {
  switch (m.t) {
    case 'welcome':
      nc.slot = m.slot; nc.token = m.token; nc.lobby = m.lobby; nc.status = 'lobby';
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
    case 'ev': if (net.role === 'client') for (const ev of m.l) onEvent(ev); break;
    case 'err': nc.err = m.msg; if (m.fatal) disconnect(false); changed(); break;
  }
}

// ---------- 开局 / 结束 ----------
const saved = { hero: 'spark' as HeroId, force: false, chapter: 0, diff: campaign.difficulty };
const remoteRecs = new Map<string, { a: RemoteActor; buf: Interp; last: WireActor | null }>();
const mateRecs = new Map<string, { buf: Interp; last: WireActor }>();
const enemyRecs = new Map<number, { e: Enemy; buf: Interp; tx: number; ty: number; tz: number; tyaw: number }>();
const moverRecs = new Map<string, { buf: Interp; at: number }>();

function beginGame(m: Extract<S2C, { t: 'start' }>) {
  const me = m.players.find(p => p.slot === nc.slot); if (!me) return;
  if (net.role !== 'client') Object.assign(saved, { hero: selected.hero, force: selected.force, chapter: selected.chapter, diff: campaign.difficulty });
  net.role = 'client';
  selected.mode = 'campaign'; selected.chapter = m.chapter; selected.hero = me.hero; selected.force = true;
  campaign.difficulty = m.diff;
  clearRemotes(); remoteRecs.clear(); mateRecs.clear(); enemyRecs.clear(); moverRecs.clear(); clock.reset();
  for (const p of m.players) {
    if (p.slot === nc.slot) continue;
    const a = new RemoteActor(p.hero, p.slot, p.name); a.slot = p.slot; a.puppet = true; addRemote(a);
    remoteRecs.set('p' + p.slot, { a, buf: new Interp(8, [6]), last: null });
  }
  player.name = me.name;
  netHooks.prepCmd = prepCmd; netHooks.afterPlayer = afterPlayer; netHooks.clientPre = clientPre; netHooks.clientPost = clientPost;
  netHooks.reportHit = reportHit; netHooks.actorKey = keyOf;
  enemyNet.pre = enemyPre; enemyNet.post = enemyPost;
  hits.length = 0; castQueue.length = 0; postVel.copy(player.vel);
  nc.seq = 0; nc.pending.length = 0; nc.recent.length = 0; nc.hist.length = 0; placed = false;
  Object.assign(netStats, { t0: performance.now(), corr: 0, corrMax: 0, corrSum: 0, replayed: 0, mismatch: 0, samples: 0, snaps: 0, snapGapMax: 0, lastSnap: 0 });
  startChapterNet(m.chapter);
  for (const ev of m.mapEvents) currentMap.def?.event?.(ev);
  nc.status = 'game';
  console.info(`[net] 开局：第 ${m.chapter + 1} 章，${m.players.length} 人，我是座位 ${nc.slot}（${me.hero}）`);
}
/** 联网对局结束（断线 / 离开）：拆掉联网接口，回到主菜单 */
export function endNetGame() {
  if (net.role !== 'client') return;
  netHooks.prepCmd = null; netHooks.afterPlayer = null; netHooks.clientPre = null; netHooks.clientPost = null;
  netHooks.reportHit = null; netHooks.actorKey = null;
  enemyNet.pre = null; enemyNet.post = null;
  net.role = 'off'; hits.length = 0; castQueue.length = 0;
  player.downed = false; player.spectating = false; document.body.classList.remove('downed', 'spectating');
  clearRemotes(); remoteRecs.clear(); mateRecs.clear(); enemyRecs.clear(); moverRecs.clear();
  selected.hero = saved.hero; selected.force = saved.force; selected.chapter = saved.chapter; campaign.difficulty = saved.diff;
  if (game.mode !== 'menu') returnToMenu();
  if (nc.status === 'game') nc.status = nc.ws ? 'lobby' : 'closed';
}

// ---------- 本机玩家：指令、预测、校正 ----------
const _cmd = makeCmd();
/** 指令解码（校正重放用）：带移动修正 */
const decode = (w: WireCmd, c: MoveCmd) => {
  c.mx = w[2]; c.my = w[3]; c.jump = !!w[4]; c.yaw = w[5]; c.pitch = w[6]; c.use = !!w[7]; c.ads = !!w[8]; c.scoped = !!w[9]; c.fire = false;
  c.sm = w[10] ?? 1; c.ck = w[11] ?? 0; c.cvx = w[12] ?? 0; c.cvy = w[13] ?? 0; c.cvz = w[14] ?? 0; c.ng = !!w[15];
  c.ov = w.length > 16; c.ovx = w[16] ?? 0; c.ovy = w[17] ?? 0; c.ovz = w[18] ?? 0;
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
  if (player.vel.distanceToSquared(postVel) > 1e-8) {
    c.ov = true; c.ovx = rd(player.vel.x, 1000); c.ovy = rd(player.vel.y, 1000); c.ovz = rd(player.vel.z, 1000);
    player.vel.set(c.ovx, c.ovy, c.ovz);
  } else c.ov = false;
  return rd(dt, 1e4);
}
function afterPlayer(c: MoveCmd, dt: number) {
  const seq = ++nc.seq;
  const w: WireCmd = [seq, dt, c.mx, c.my, c.jump ? 1 : 0, c.yaw, c.pitch, c.use ? 1 : 0, c.ads ? 1 : 0, c.scoped ? 1 : 0, c.sm];
  if (c.ck || c.ov) w.push(c.ck, c.cvx, c.cvy, c.cvz, c.ng ? 1 : 0);
  if (c.ov) w.push(c.ovx, c.ovy, c.ovz);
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
    const err = Math.hypot(h.x - s[1], h.y - s[2], h.z - s[3]);
    if (err <= 0.05) return;
    netStats.corr++; netStats.corrSum += err; netStats.corrMax = Math.max(netStats.corrMax, err);
  }
  const yaw = player.yaw, pitch = player.pitch;
  player.pos.set(s[1], s[2], s[3]); player.vel.set(s[4], s[5], s[6]); player.onGround = !!(s[9] & 1);
  for (const e of H) {   // 从服务器的位置开始，把服务器还没执行到的指令重放一遍
    decode(e.w, _cmd); player.yaw = _cmd.yaw; player.pitch = _cmd.pitch;
    stepPlayerCmd(_cmd, e.w[1], true);
    e.x = player.pos.x; e.y = player.pos.y; e.z = player.pos.z; if (!force) netStats.replayed++;
  }
  player.yaw = yaw; player.pitch = pitch; postVel.copy(player.vel);
}
let placed = false;

// ---------- 快照 ----------
function applySnap(m: Extract<S2C, { t: 'snap' }>) {
  const now = performance.now();
  clock.sample(m.st, now); netStats.snaps++;
  if (netStats.lastSnap) netStats.snapGapMax = Math.max(netStats.snapGapMax, now - netStats.lastSnap);
  netStats.lastSnap = now; nc.serverMode = m.mode;
  const seenMates = new Set<string>();
  for (const s of m.a) {
    const key = s[0];
    if (key === 'p' + nc.slot) { applyMe(s); reconcile(m.ack, s, !placed); placed = true; continue; }
    if (key[0] === 'p') { const r = remoteRecs.get(key); if (r) { r.buf.push(m.st, s.slice(1, 9) as number[]); r.last = s; r.a.tempArmor = s[20] ?? 0; } continue; }
    if (key.startsWith('m:')) {
      seenMates.add(key);
      let r = mateRecs.get(key);
      const id = key.slice(2) as MateId;
      if (!mates.some(x => x.active && x.hero === id)) spawnMate(id, new V3(s[1], s[2], s[3]), s[7]);
      if (!r) { r = { buf: new Interp(8, [6]), last: s }; mateRecs.set(key, r); }
      r.buf.push(m.st, s.slice(1, 9) as number[]); r.last = s;
      const mt = mates.find(x => x.active && x.hero === id); if (mt) mt.tempArmor = s[20] ?? 0;
    }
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
}
/** 自己：生命、护甲、倒地 / 观战（移动预测要知道：倒地时原地不动，和服务器一样） */
function applyMe(s: WireActor) {
  player.hp = s[10]; player.maxHp = s[11]; player.tempArmor = s[20] ?? 0;
  const dn = !!(s[9] & 2), sp = !!(s[9] & 4);
  if (dn !== player.downed) {
    player.downed = dn; document.body.classList.toggle('downed', dn);
    if (dn) { ws.firing = false; ws.ads = false; netStats.downs++; hooks.callout('playerDown'); } else { hooks.callout('revived'); }
    hooks.refreshHud();
  }
  if (sp !== player.spectating) {
    player.spectating = sp; document.body.classList.toggle('spectating', sp); vmScene.visible = !sp;
    if (sp) { ws.firing = false; ws.ads = false; hooks.feed('<em style="color:#ff8a7a">你已阵亡</em> · 观战中，到下一个存档点复活'); }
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
    case 'fail': hooks.feed('<em style="color:#ff8a7a">任务失败</em> · 3 秒后从存档点继续'); return;
    case 'retry': {
      // 全灭读档：本地的敌人、敌方弹体、技能物件全部清掉（马上会按服务器的快照重新生成）
      resetEnemies(); resetOrbs(); resetTurret(); clearGear(); enemyRecs.clear();
      ws.firing = false; placed = false;
      hooks.wave?.('从存档点继续', '');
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
  const rn = realNow(); if (netStats.lastStep) { const g = rn - netStats.lastStep; netStats.stallMax = Math.max(netStats.stallMax, g); if (g > 250) netStats.stalls++; } netStats.lastStep = rn;
  frameRT = clock.renderT();
  for (const mv of movers) {
    const r = moverRecs.get(moverKey(mv)); if (!r || r.buf.empty) continue;
    r.buf.get(frameRT, tmp); puppetMover(mv, tmp[0], tmp[1], tmp[2], r.at, dt);
  }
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
function clientPost(dt: number) {
  // 别的玩家
  for (const r of remoteRecs.values()) {
    const a = r.a, s = r.last; if (!s || r.buf.empty) continue;
    const over = Math.min(r.buf.get(frameRT, tmp), 0.25);
    a.pos.set(tmp[0] + tmp[3] * over, tmp[1], tmp[2] + tmp[5] * over); a.vel.set(tmp[3], tmp[4], tmp[5]);
    a.yaw = tmp[6]; a.pitch = tmp[7];
    a.onGround = !!(s[9] & 1); a.downed = !!(s[9] & 2); a.spectating = !!(s[9] & 4); a.hp = s[10]; a.maxHp = s[11];
    const L = a.look; L.weapon = s[12]; L.ads = s[13]; L.reload = s[14]; L.swap = s[15]; L.shot = s[16]; L.act = s[17]; L.actT = s[18]; L.low = s[19];
  }
  // AI 队友
  for (const mt of mates) {
    const r = mateRecs.get('m:' + mt.hero); if (!mt.active || !r || r.buf.empty) continue;
    const s = r.last; r.buf.get(frameRT, tmp);
    mt.pos.set(tmp[0], tmp[1], tmp[2]); mt.vel.set(tmp[3], tmp[4], tmp[5]); mt.yaw = tmp[6];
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
    const m: Extract<C2S, { t: 'in' }> = { t: 'in', f: [...nc.recent, ...nc.pending], look: { w: look.weapon, ad: rd(look.ads), rl: rd(look.reload), sw: rd(look.swap), sh: look.shot, act: look.act, at: rd(look.actT), lo: rd(look.low) } };
    if (hits.length) { m.h = hits.splice(0); }
    if (castQueue.length) { m.c = castQueue.splice(0); for (const c of m.c) { netStats.casts[c.k] = (netStats.casts[c.k] || 0) + 1; if (ULTS.has(c.k)) ultHold = now + Math.max(600, netStats.rtt * 3); } }
    if (abil.hero.id === 'egret') m.bm = beam.target ? [keyOf(beam.target), 0] : beam.enemyRef ? ['', beam.enemyRef.nid] : ['', 0];
    send(m);
    nc.recent = nc.pending.slice(-RESEND); nc.pending = []; nc.lastSend = now;
  }
  if (now - nc.lastPing > 1000) { nc.lastPing = now; send({ t: 'ping', c: now }); }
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
  for (const [k, r] of remoteRecs) out[k] = [rd(r.a.pos.x), rd(r.a.pos.y), rd(r.a.pos.z)];
  return out;
}
export const actorCount = () => actors.length;
