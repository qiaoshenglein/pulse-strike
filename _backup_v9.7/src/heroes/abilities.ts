// 英雄技能：Shift 机动、F 战术、Q 终极 + 被动
// M5c：技能不再只认「本机玩家」，而是作用在一个「施放者」（HeroCtx）上 —— 谁的身体、谁的冷却、谁的终极充能、朝哪瞄准：
//   单机 / 联网客户端：施放者永远是本机玩家（localCtx），和原来完全一样
//   联网服务器：每个真人一个 HeroCtx（房主就是 localCtx），收到客户端的施放事件时用 withCtx 切过去执行同一套代码
// 联网客户端按下技能键：
//   机动（冲刺 / 盾冲 / 钩索 / 推进背包）：本地照常执行（移动预测），这一步的速度随输入指令发给服务器（game/player.ts 的 MoveCmd）
//   其他技能：发施放事件给服务器（castQueue）；EMP 手雷本地先扔一颗只有画面的，其余等服务器的快照（屏障本地先举起来）
import { V3, clamp, type Vec3 } from '../core/util';
import { camera } from '../core/render';
import { Sfx } from '../core/audio';
import { player, game, ult, ultSink, buffs, camFx, hooks, type Ctl } from '../game/state';
import { moveInputDir, panOf, volOf } from '../game/player';
import { rayWorld, floorAt } from '../world/physics';
import { enemies, damageEnemy } from '../enemies/manager';
import { canSee } from '../enemies/common';
import { activateUltAt, findTurretSpot, turret } from '../ultimate/turret';
import { setLoadout, ws, weakMul } from '../weapons/system';
import { HEROES, type HeroDef, type HeroId } from './defs';
import { holdBarrier, dropBarrier, barrierActive, castDome, domeActive, dropBeacon, throwGrenade, empBurst, showRope, updateGear, clearGear, gearHooks, attachNano, resurrectFx, jetFx } from './gear';
import { actors, giveArmor, chestOf, type Actor } from '../game/actors';
import { stopBeam } from '../weapons/beam';
import { burst } from '../fx/effects';
import type { Enemy } from '../enemies/enemy';
import { net, netHooks, castQueue } from '../net/state';

const _v = new V3(), _v2 = new V3(), _d = new V3(), _eye = new V3(), _g = new V3();

// =====================================================================
// 施放者
// =====================================================================
function makeAbilState(h: HeroDef) {
  return {
    hero: h,
    mobCd: 0, tacCd: 0,
    tacHeld: false,                 // 正举着屏障（铁砧）
    tacKey: false,                  // F 正按着
    energy: h.tactical.energy ?? 800, brokenT: 0, idleT: 0,   // 铁砧屏障能量；打空后 brokenT 秒恢复
    scanT: 10,                      // 渡鸦被动：下次自动扫描
    ultT: 0,                        // 持续型终极剩余时间（穹顶 / 解析），HUD 显示
    grapple: new V3(), grappleT: 0,
    chargeHit: new Set<Enemy>(),
    /** 第三人称动作（镜像 / 联网 / 过场用）：throw / shield / grapple / charge / dash */
    act: '' as string, actT: 0,
    lastCast: { key: '', t: 0, at: new V3(), dir: new V3() },
  };
}
export type AbilState = ReturnType<typeof makeAbilState>;
/** 本机玩家的技能状态（HUD 读取） */
export const abil: AbilState = makeAbilState(HEROES.spark);

/** 施放者的身体：本机玩家（player）或远端玩家（RemoteActor） */
export interface HeroBody extends Actor { pitch: number; speedMul: number; ctl: Ctl; netCk?: number }
export interface HeroCtx {
  b: HeroBody; st: AbilState; ult: { charge: number; cost: number };
  /** 这台机器上的本机玩家：用相机瞄准、读键盘移动方向、举盾时禁止开火、转管减速、在本地模拟技能接管的移动 */
  local: boolean;
  key: string;   // 联网键（服务器用）
  /** 服务器执行施放事件时：客户端给的瞄准起点 / 方向 / 投掷位置 / 速度 / 目标 */
  cast: { o?: Vec3; d?: Vec3; at?: Vec3; v?: Vec3; tgt?: Actor | null } | null;
  chargeOn: boolean;   // 服务器：上一步是否在盾冲
}
export const localCtx: HeroCtx = { b: player as unknown as HeroBody, st: abil, ult, local: true, key: '', cast: null, chargeOn: false };
let C: HeroCtx = localCtx;
/** 当前施放者（服务器结算击杀归属用） */
export const curCtx = () => C;
/** 以 ctx 为施放者执行 fn：期间的伤害 / 治疗给 ctx 的终极充能 */
export function withCtx<T>(ctx: HeroCtx, fn: () => T): T {
  const pc = C, pu = ultSink.u; C = ctx; ultSink.u = ctx.ult;
  try { return fn(); } finally { C = pc; ultSink.u = pu; }
}
/** 服务器：这一局所有真人的施放者（第一个是房主 = localCtx） */
export const serverCtxs: HeroCtx[] = [];
export function makeHeroCtx(b: HeroBody, hero: HeroId, key: string): HeroCtx {
  const h = HEROES[hero];
  return { b, st: makeAbilState(h), ult: { charge: 0, cost: h.ult.cost }, local: false, key, cast: null, chargeOn: false };
}
const ctxOfHero = (id: HeroId) => net.role === 'server' ? serverCtxs.find(c => c.st.hero.id === id) || null : (abil.hero.id === id ? localCtx : null);
/** 联网客户端的本机施放：只发事件 / 做本地预测 */
const netLocal = () => net.role === 'client' && C.local;
const r3 = (v: Vec3) => [Math.round(v.x * 1000) / 1000, Math.round(v.y * 1000) / 1000, Math.round(v.z * 1000) / 1000];
function sendCast(k: string, extra: { at?: Vec3; v?: Vec3; tgt?: Actor } = {}) {
  aimO(_eye); aimD(_d);
  castQueue.push({ k, o: r3(_eye), d: r3(_d), at: extra.at ? r3(extra.at) : undefined, v: extra.v ? r3(extra.v) : undefined, tgt: extra.tgt ? netHooks.actorKey?.(extra.tgt) : undefined });
}

/** 瞄准起点：本机用相机；服务器用客户端报告的，没有就用眼睛位置 */
function aimO(out: Vec3) { if (C.cast?.o) return out.copy(C.cast.o); if (C.local) return out.copy(camera.position); return out.set(C.b.pos.x, C.b.pos.y + C.b.eye, C.b.pos.z); }
function aimD(out: Vec3) {
  if (C.cast?.d) return out.copy(C.cast.d).normalize();
  if (C.local) return camera.getWorldDirection(out);
  const cp = Math.cos(C.b.pitch); return out.set(-Math.sin(C.b.yaw) * cp, Math.sin(C.b.pitch), -Math.cos(C.b.yaw) * cp);
}

/** 换英雄：生命、移速、武器、技能全部按英雄数据设置（每局开始时由 flow.resetGame 调用；只作用于本机玩家） */
export function applyHero(id: HeroId) {
  const h = abil.hero = HEROES[id] || HEROES.spark;
  player.hero = h.id; player.maxHp = h.hp; player.hp = h.hp; player.speed = h.speed; player.dmgTaken = h.dmgTaken; player.aggro = h.aggro;
  ult.cost = h.ult.cost; weakMul.v = h.passive.weakMul ?? 1;
  setLoadout(h.weapons);
  resetAbilities();
}
function resetCtx(ctx: HeroCtx) {
  const s = ctx.st;
  s.mobCd = 0; s.tacCd = 0; s.tacHeld = false; s.tacKey = false; s.energy = s.hero.tactical.energy ?? 0; s.brokenT = 0; s.idleT = 0;
  s.scanT = 4; s.ultT = 0; s.act = ''; s.actT = 0; s.chargeHit.clear(); ctx.chargeOn = false;
  ctx.b.ctl.kind = ''; ctx.b.speedMul = 1;
}
/** 冷却清零、技能物件全部收起（开局 / 读档）；服务器上所有真人一起重置 */
export function resetAbilities() {
  resetCtx(localCtx);
  if (net.role === 'server') for (const c of serverCtxs) if (c !== localCtx) resetCtx(c);
  buffs.weakUntil = 0;
  for (const a of actors) { a.tempArmor = 0; a.tempArmorT = 0; }
  stopBeam(); clearGear();
}
const canAct = () => game.mode === 'play' && !game.cine && !C.b.downed && !C.b.spectating && C.b.hp > 0;
/** 冷却还剩多少时不让放：服务器宽容 1 秒（客户端的冷却比服务器早开始计时，差一个网络延迟） */
const cdBlock = (cd: number) => cd > (net.role === 'server' ? 1 : 0);
function cast(key: string, at: Vec3, dir: Vec3) { const c = C.st.lastCast; c.key = key; c.t = performance.now(); c.at.copy(at); c.dir.copy(dir); }
const fwdFlat = (out: Vec3) => out.set(-Math.sin(C.b.yaw), 0, -Math.cos(C.b.yaw));
const eyePos = (out: Vec3) => out.set(C.b.pos.x, C.b.pos.y + C.b.eye, C.b.pos.z);
const setAct = (a: string) => { C.st.act = a; C.st.actT = 0; };
const isMe = (a: Actor) => a === (C.b as Actor);

// =====================================================================
// Shift：机动（只在本机模拟；联网时这一步的速度随输入指令发给服务器）
// =====================================================================
export function useMobility() {
  const st = C.st, b = C.b, h = st.hero, m = h.mobility;
  if (!C.local || !canAct() || st.mobCd > 0 || b.ctl.kind) return false;
  if (h.id === 'spark') {
    // 脉冲冲刺：沿移动输入方向（没有输入就向前）6 米，空中也能用
    if (!moveInputDir(_d)) fwdFlat(_d);
    b.ctl.kind = 'dash'; b.ctl.t = 0; b.ctl.noGrav = true; b.ctl.v.copy(_d).multiplyScalar(m.dist / m.dur).setY(0);
    st.mobCd = m.cd; setAct('dash'); cast('dash', b.pos, _d);
    camFx.kickV -= 1.5; Sfx.play('railReady', 0, 0.7);
    burst(_v.set(b.pos.x, b.pos.y + 1, b.pos.z), 20, [1.5, 4, 6], 3, 0.15, 0.35);
    return true;
  }
  if (h.id === 'anvil') {
    // 盾冲：向前冲撞，路上的敌人吃 60 伤害并被撞开；撞墙提前结束
    fwdFlat(_d);
    b.ctl.kind = 'charge'; b.ctl.t = 0; b.ctl.noGrav = false; b.ctl.v.copy(_d).multiplyScalar(m.dist / m.dur);
    st.chargeHit.clear(); st.mobCd = m.cd; setAct('charge'); cast('charge', b.pos, _d);
    Sfx.play('slamCharge', 0, 0.8);
    return true;
  }
  if (h.id === 'egret') {
    // 推进背包：先往上推 4 米，然后缓降；空中按移动键控制方向
    b.ctl.kind = 'jet'; b.ctl.t = 0; b.ctl.noGrav = true; b.onGround = false;
    b.ctl.v.set(b.vel.x, m.rise / m.riseT, b.vel.z);
    st.mobCd = m.cd; setAct('jet'); cast('jet', b.pos, fwdFlat(_d));
    Sfx.play('jet', 0, 0.9);
    return true;
  }
  // 渡鸦 · 钩索：准星方向 30 米内要打到墙面 / 顶棚
  aimO(_eye); aimD(_d);
  const r = rayWorld(_eye, _d, m.range);
  if (!r.n || r.t >= m.range - 0.01 || r.t < 2) { Sfx.play('empty'); return false; }
  st.grapple.copy(_eye).addScaledVector(_d, r.t - 0.15);
  st.grappleT = 0;
  b.ctl.kind = 'grapple'; b.ctl.t = 0; b.ctl.noGrav = true; b.onGround = false;
  st.mobCd = m.cd; setAct('grapple'); cast('grapple', st.grapple, _d);
  Sfx.play('rail', 0, 0.5);
  return true;
}
/** 盾冲撞到的敌人：伤害 + 击退（Boss 只吃伤害）。本机模拟和服务器都用它 */
function chargeHits() {
  const st = C.st, b = C.b, m = st.hero.mobility;
  for (const e of enemies) {
    if (!e.alive || st.chargeHit.has(e)) continue;
    e.aimPoint(_v); const dx = _v.x - b.pos.x, dz = _v.z - b.pos.z, d = Math.hypot(dx, dz);
    const reach = m.radius + (e.type.moveR ?? 0) + (e.type.boss ? 1 : 0);
    if (d > reach || Math.abs(_v.y - (b.pos.y + 1)) > (e.type.boss ? 8 : 2)) continue;
    st.chargeHit.add(e);
    _d.set(dx, 0, dz).normalize();
    damageEnemy(e, m.dmg, false, _v, _d, 'player');
    if (!e.type.boss && !e.type.flying) e.vel.addScaledVector(_d, 9);
    if (C.local) camFx.shake = Math.max(camFx.shake, 0.45);
    Sfx.play('slam', panOf(e.pos), volOf(e.pos));
    burst(_v, 24, [1, 4, 5], 5, 0.18, 0.4);
  }
}
function updateMobility(dt: number) {
  const b = C.b, c = b.ctl, st = C.st, m = st.hero.mobility;
  if (!c.kind) return;
  if (b.downed || game.mode !== 'play') { endCtl(); return; }
  if (c.kind === 'dash') {
    if (c.t >= m.dur) { b.vel.copy(c.v).normalize().multiplyScalar(7); endCtl(); }
  } else if (c.kind === 'charge') {
    chargeHits();
    const blocked = c.t > 0.05 && Math.hypot(b.vel.x, b.vel.z) < 1;
    if (c.t >= m.dur || blocked) { if (blocked) { camFx.shake = Math.max(camFx.shake, 0.4); Sfx.play('land'); } b.vel.multiplyScalar(0.2); endCtl(); }
  } else if (c.kind === 'jet') {
    // 上升段：匀速上升 riseT 秒；之后缓降（最快每秒 2.4 米），落地或 4 秒后结束
    const dir = moveInputDir(_d) ? _d : null;
    const hx = dir ? dir.x * m.drift : b.vel.x * 0.98, hz = dir ? dir.z * m.drift : b.vel.z * 0.98;
    c.v.x = hx; c.v.z = hz;
    if (c.t < m.riseT) c.v.y = m.rise / m.riseT;
    else c.v.y = Math.max(-m.glide, c.v.y - 22 * dt);
    jetFx(_v.set(b.pos.x + Math.sin(b.yaw) * 0.25, b.pos.y + 1.1, b.pos.z + Math.cos(b.yaw) * 0.25), c.t < m.riseT);
    if ((c.t > m.riseT && b.onGround) || c.t > 4) endCtl();
  } else if (c.kind === 'grapple') {
    eyePos(_eye); _d.copy(st.grapple).sub(_eye); const dist = _d.length();
    c.v.copy(_d).divideScalar(Math.max(dist, 1e-3)).multiplyScalar(m.speed * Math.min(1, 0.5 + c.t * 3));
    showRope(_v.copy(camera.position).addScaledVector(_v2.set(-0.25, -0.25, 0).applyQuaternion(camera.quaternion), 1), st.grapple);
    const stalled = c.t > 0.15 && b.vel.length() < 2;
    if (dist < 1.3 || c.t > 1.6 || stalled) {
      // 到了：保留一点惯性，挂在墙边时往上送一下，方便翻上平台
      b.vel.copy(c.v).multiplyScalar(0.3); b.vel.y = Math.max(b.vel.y, 4.5);
      endCtl();
    }
  }
}
function endCtl() { const b = C.b, st = C.st; b.ctl.kind = ''; b.ctl.noGrav = false; showRope(null); if (st.act === 'dash' || st.act === 'charge' || st.act === 'grapple' || st.act === 'jet') st.act = ''; }
/** 服务器：远端玩家的指令里写着正在盾冲 → 结算撞到的敌人（每次盾冲每个敌人只算一次） */
function serverCharge() {
  const on = C.st.hero.id === 'anvil' && C.b.netCk === 2;
  if (on && !C.chargeOn) C.st.chargeHit.clear();
  C.chargeOn = on;
  if (on) chargeHits();
}

// =====================================================================
// F：战术
// =====================================================================
export function tacticalDown() {
  const st = C.st, b = C.b;
  st.tacKey = true;
  const h = st.hero, t = h.tactical;
  if (!canAct()) return false;
  if (h.id === 'anvil') {
    if (st.brokenT > 0 || st.energy <= 0) { Sfx.play('empty'); return false; }
    st.tacHeld = true; setAct('shield');
    if (netLocal()) sendCast('shieldOn');
    return true;
  }
  if (cdBlock(st.tacCd)) return false;
  if (h.id === 'spark') {
    // EMP 手雷：从准星方向抛出，碰到敌人或 1.1 秒后爆开
    aimD(_d);
    if (C.cast?.at && C.cast.v) { _v.copy(C.cast.at); _v2.copy(C.cast.v); }
    else {
      aimO(_v).addScaledVector(_d, 0.6);
      _v2.copy(_d).multiplyScalar(t.speed).addScaledVector(b.vel, 0.5); _v2.y += 3.2;
    }
    const ctx = C;   // 爆开时伤害算这个人的（终极充能、击杀归属）
    throwGrenade(_v, _v2, t.fuse, (p) => withCtx(ctx, () => applyEmp(p, t.radius, t.stun, t.shieldOff, t.dmg, 'player')));
    st.tacCd = t.cd; setAct('throw'); cast('emp', _v, _d);
    if (netLocal()) sendCast('emp', { at: _v, v: _v2 });   // 本地这一颗只有画面（伤害在客户端不结算）
    return true;
  }
  if (h.id === 'egret') {
    // 纳米无人机：准星指着的队友（锥角 0.2）→ 离准星最近的队友（锥角 0.45）→ 自己
    const who = C.cast?.tgt ?? nanoTarget(t.range);
    giveArmor(who, t.armor, t.dur); attachNano(who, t.dur);
    st.tacCd = t.cd; setAct('throw'); cast('nano', who.pos, fwdFlat(_d));
    if (netLocal()) sendCast('nano', { tgt: who });
    if (net.role !== 'server') hooks.feed(`<em style="color:#7fe0a8">✚ 纳米无人机</em> → ${isMe(who) ? '自己' : who.name}（+${t.armor} 护甲）`);
    hooks.refreshHud();
    return true;
  }
  // 渡鸦 · 治疗信标：放在脚下（联网客户端：等服务器的快照再显示）
  if (!netLocal()) dropBeacon(b.pos, t.dur, t.heal, b.pos.y);
  st.tacCd = t.cd; setAct('throw'); cast('beacon', b.pos, fwdFlat(_d));
  if (netLocal()) sendCast('beacon');
  if (net.role !== 'server') hooks.feed('<em style="color:#9dff6a">✚ 治疗信标</em>');
  return true;
}
export function tacticalUp() {
  const st = C.st; st.tacKey = false;
  if (st.tacHeld) {
    st.tacHeld = false; dropBarrier('player'); if (st.act === 'shield') st.act = '';
    if (netLocal()) sendCast('shieldOff');
  }
}

/** 纳米无人机的目标：先看准星正对着的，再看离准星最近的（都要在 range 米内、视线内），都没有就给自己 */
function nanoTarget(range: number): Actor {
  aimD(_d); const eye = aimO(_eye);
  let best: Actor | null = null, bs = 0.45;
  for (const a of actors) {
    if (isMe(a) || !a.active || a.spectating || a.downed || a.hp <= 0) continue;
    chestOf(a, _v); _v2.copy(_v).sub(eye); const dist = _v2.length(); if (dist > range || dist < 0.3) continue;
    const ang = Math.acos(clamp(_v2.dot(_d) / dist, -1, 1)) - 0.4 / dist;
    if (ang < bs && canSee(eye, _v)) { bs = ang; best = a; }
  }
  return best || (C.b as Actor);
}
/** EMP 爆开：5 米内的机兵瘫痪（Boss 与护盾塔免疫，只吃伤害），盾兵能量盾关闭；AI 火花也用它 */
export function applyEmp(p: Vec3, radius: number, stun: number, shieldOff: number, dmg: number, source: 'player' | 'ally') {
  empBurst(p, radius);
  let n = 0;
  for (const e of enemies) {
    if (!e.alive) continue;
    e.aimPoint(_v); const d = _v.distanceTo(p);
    if (d > radius + (e.type.moveR ?? 0)) continue;
    damageEnemy(e, dmg, false, _v, _d.copy(_v).sub(p).normalize(), source);
    if (!e.alive) { n++; continue; }
    if (e.type.boss || e.type.id === 'pylon') continue;
    e.stunT = Math.max(e.stunT, stun); n++;
    const sh = e.ai?.sh;
    if (e.type.id === 'shield' && sh) {   // 盾兵：护盾直接关掉 shieldOff 秒（之后按原来的规则以 40% 再生）
      sh.hp = 0; sh.down = Math.max(sh.down, shieldOff); sh.breakT = 0;
      const mesh = (e as any).shieldMesh; if (mesh) mesh.visible = false;
    }
  }
  if (n >= 2 && source === 'player' && C.local) hooks.feed(`<em style="color:#58f3ff">⚡ EMP</em> 瘫痪 ${n} 个目标`);
  return n;
}
function updateTactical(dt: number) {
  const st = C.st, b = C.b, h = st.hero, t = h.tactical;
  if (h.id !== 'anvil') return;
  // 铁砧屏障：按住 F 时屏障跟在身前 1.4 米，挡住能量弹、激光、火箭；被打掉的伤害扣能量
  if (st.brokenT > 0) { st.brokenT -= dt; if (st.brokenT <= 0) { st.energy = t.energy; if (C.local) Sfx.play('ultReady', 0, 0.4); } }
  const holding = st.tacHeld && st.tacKey && canAct() && st.brokenT <= 0 && st.energy > 0;
  if (holding) {
    fwdFlat(_d); _v.copy(b.pos).addScaledVector(_d, 1.4);
    holdBarrier(_v, _d, b.pos.y);
    st.idleT = 0;
    if (C.local) { b.speedMul = 0.65; ws.block = true; }
    if (st.act !== 'shield') setAct('shield');
  } else {
    if (st.tacHeld) tacticalUp();
    st.idleT += dt;
    if (st.brokenT <= 0 && st.idleT > t.delay) st.energy = Math.min(t.energy, st.energy + t.regen * dt);
  }
}
gearHooks.barrierDamaged = (dmg: number) => {
  if (net.role === 'client') return;   // 联网客户端：能量以服务器为准（快照里带回来）
  const ctx = ctxOfHero('anvil'); if (!ctx) return;
  withCtx(ctx, () => {
    const st = C.st, t = st.hero.tactical;
    st.energy -= dmg * 2;   // 屏障按伤害的 2 倍扣能量（敌人伤害已经按难度缩放过）
    if (st.energy <= 0) {
      st.energy = 0; st.brokenT = t.broken; tacticalUp();
      Sfx.play('shieldBreak', 0, 1); if (C.local) hooks.feed('<em style="color:#ff8a5a">屏障被打碎</em>　' + t.broken + ' 秒后恢复');
    }
  });
};

// =====================================================================
// Q：终极
// =====================================================================
export function ultReadyFor() {
  if (C.ult.charge < C.ult.cost) return false;
  if (C.st.hero.id === 'spark') return turret.state === 'idle';
  return C.st.ultT <= 0;
}
export function canUseUlt() { return canAct() && ultReadyFor(); }
export function useUlt() {
  if (!canUseUlt()) return false;
  const st = C.st, b = C.b, h = st.hero, u = h.ult;
  if (h.id === 'spark') {
    // 轨道炮台：准星前方 2~7 米处找落点（联网客户端：把落点发给服务器，炮台等快照再显示）
    if (C.cast?.at) _g.copy(C.cast.at); else findTurretSpot(_g, aimO(_eye), aimD(_d), b.pos);
    C.ult.charge = 0;
    if (netLocal()) { sendCast('turret', { at: _g }); return true; }
    activateUltAt(_g, b.yaw + Math.PI); game.ultsUsed++; cast('turret', _g, fwdFlat(_d));
    return true;
  }
  C.ult.charge = 0; game.ultsUsed++;
  if (h.id === 'egret') {
    if (netLocal()) { sendCast('res'); return true; }   // 复苏的效果和光环都由服务器结算 / 广播
    // 复苏：15 米内倒地的队友立即站起；范围内所有人（包括自己）回满生命；观战的不算
    let up = 0, healed = 0;
    for (const a of actors) {
      if (!a.active || a.spectating || Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) > u.radius || Math.abs(a.pos.y - b.pos.y) > 6) continue;
      if (a.downed) { hooks.reviveActor(a, 1); if (!a.downed) up++; }
      if (!a.downed) { a.hp = a.maxHp; healed++; }
    }
    resurrectFx(b.pos, u.radius); cast('resurrect', b.pos, fwdFlat(_d));
    hooks.feed(`<em style="color:#7fe0a8">✚ 复苏</em> ${up ? `扶起 ${up} 人 · ` : ''}${healed} 人回满生命`);
    hooks.refreshHud();
    return true;
  }
  if (h.id === 'anvil') {
    st.ultT = u.dur;
    if (netLocal()) { sendCast('dome'); return true; }
    castDome(_v.set(b.pos.x, b.pos.y, b.pos.z), u.radius, u.dur);
    cast('dome', b.pos, fwdFlat(_d));
    hooks.feed('<em style="color:#58f3ff">◉ 穹顶</em> 展开');
  } else {
    // 解析：50 米内全部敌人透视标记 10 秒，全队打弱点 ×1.5
    st.ultT = u.dur;
    if (netLocal()) { sendCast('analyze'); Sfx.play('lock', 0, 1); return true; }
    const now = performance.now(); let n = 0;
    for (const e of enemies) if (e.alive && e.pos.distanceTo(b.pos) < u.radius) { e.markedUntil = now + u.dur * 1000; n++; }
    buffs.weakUntil = now + u.dur * 1000; buffs.weakMul = u.weakMul;
    cast('analyze', b.pos, fwdFlat(_d));
    Sfx.play('lock', 0, 1); Sfx.play('ultReady', 0, 0.7);
    hooks.feed(`<em style="color:#4ee6c8">◈ 解析</em> 标记 ${n} 个目标 · 弱点伤害 ×${u.weakMul}`);
  }
  return true;
}

// =====================================================================
// 被动 + 每步更新（在玩家移动之前调用）
// =====================================================================
function updatePassive(dt: number) {
  const st = C.st, h = st.hero;
  if (h.id === 'raven' && canAct()) {
    st.scanT -= dt;
    if (st.scanT <= 0) {
      st.scanT = h.passive.every; eyePos(_eye); const now = performance.now(); let n = 0;
      for (const e of enemies) if (e.alive && !e.hidden && e.aimPoint(_v).distanceTo(_eye) < 50 && canSee(_eye, _v)) { e.markedUntil = Math.max(e.markedUntil, now + 6500); n++; }
      if (n >= 2) { Sfx.play('lock', 0, 0.4); hooks.feed(`<em style="color:#4ee6c8">◈ 鹰眼</em> 标记 ${n} 个目标`); }
    }
  }
}
function stepCtx(dt: number) {
  const st = C.st, b = C.b;
  if (C.local) { b.speedMul = 1; ws.block = false; }
  st.mobCd = Math.max(0, st.mobCd - dt); st.tacCd = Math.max(0, st.tacCd - dt); st.ultT = Math.max(0, st.ultT - dt);
  if (st.act) { st.actT += dt; if ((st.act === 'throw' && st.actT > 0.55)) st.act = ''; }
  if (C.local) updateMobility(dt); else serverCharge();
  updateTactical(dt);
  if (net.role !== 'client') updatePassive(dt);   // 联网客户端：标记由服务器的快照带回来
  if (st.hero.id === 'anvil' && st.ultT > 0 && !domeActive() && net.role !== 'client') st.ultT = 0;
  // 铁砧转管预热时走得慢一点
  if (C.local && ws.spin > 0.05) b.speedMul *= 0.85;
  // 服务器：远端玩家的被动终极充能（房主的在游戏循环里加）
  if (C.ult !== ult) C.ult.charge = Math.min(C.ult.cost, C.ult.charge + ult.passive * dt);
}
export function updateAbilities(dt: number) {
  if (net.role === 'server') { for (const c of serverCtxs) withCtx(c, () => stepCtx(dt)); }
  else stepCtx(dt);
  updateGear(dt);
}

/** HUD 用：两个技能的冷却进度 / 文字（本机玩家） */
export function abilityHud() {
  const h = abil.hero;
  const mob = { name: h.mobility.name, cd: abil.mobCd, max: h.mobility.cd, ready: abil.mobCd <= 0 && !player.ctl.kind };
  let tac: { name: string; cd: number; max: number; ready: boolean; bar?: number; on?: boolean };
  if (h.id === 'anvil') tac = { name: h.tactical.name, cd: abil.brokenT, max: h.tactical.broken, ready: abil.brokenT <= 0 && abil.energy > 0, bar: abil.energy / h.tactical.energy, on: barrierActive('player') };
  else tac = { name: h.tactical.name, cd: abil.tacCd, max: h.tactical.cd, ready: abil.tacCd <= 0 };
  return { mob, tac, ultName: h.ult.name, ultT: abil.ultT, ultMax: h.ult.dur ?? 0 };
}
export const heroName = () => abil.hero.name;
