// 远端角色
//   RemoteActor：一个「远端玩家」在本机的模拟 —— 和本机玩家走同一套移动物理（stepBody），由输入指令驱动；
//                在 actors[] 里，敌人会打它、它会倒地、能被扶起、会坐电梯、能吃医疗包、计入敌人按人数缩放
//   RemoteControl：收到的姿态快照按「现在 − 延迟」插值显示（M5 联网时，非权威端看别人的角色用它）
// 镜像模式：__pulse.mirror() 生成一个 RemoteActor，延迟 150ms 复读你的输入指令（移动、跳跃、视角、互动键、开镜）
//   它从你旁边 2.5 米出发、自己做碰撞，所以撞墙、上楼梯、坐电梯都是它自己算的 —— 等于一个本地模拟的远端玩家
//   你倒地或观战时，键盘照样驱动分身：可以开着分身走到你身边按住 E 把你扶起来，或者替你走到下一个存档点
//   分身开枪只播动作、不造成伤害（伤害判定放到 M5 和服务器判定一起做）
import { V3, wrapAngle, lerp, type Vec3 } from '../../core/util';
import { player, game, hooks } from '../../game/state';
import { addActor, removeActor, nextActorId, absorb, type Body } from '../../game/actors';
import { stepCmdBody, stepDowned, localCmd, makeCmd, type MoveCmd } from '../../game/player';
import { panOf, volOf } from '../../game/player';
import { Sfx } from '../../core/audio';
import { cellOf, nearestFree, NAV } from '../../world/nav';
import { floorAt } from '../../world/physics';
import { HeroAvatar } from '../avatar';
import { makePose, copyPose, type PoseState } from '../anim';
import { HEROES, SLOT_COLORS, type HeroId } from '../defs';
import { buildLocalPose } from './local';
import { burst } from '../../fx/effects';
import { net, netHooks } from '../../net/state';
import type { Ctl } from '../../game/state';

// =====================================================================
// RemoteActor
// =====================================================================
/** 统计（自动测试报告用）：分身被打了几次、承伤、倒地、被扶起、阵亡 */
export const remoteStats = { hits: 0, dmg: 0, downs: 0, revives: 0, deaths: 0 };
export const resetRemoteStats = () => Object.assign(remoteStats, { hits: 0, dmg: 0, downs: 0, revives: 0, deaths: 0 });
/** 指令 + 第三人称显示用的状态（武器、换弹、开火计数、动作），联网时一起发 */
export interface Frame { t: number; dt: number; cmd: MoveCmd; look: PoseState }
export class RemoteActor implements Body {
  id = nextActorId(); name: string; hero: HeroId; kind = 'remote' as const; color: string;
  pos = new V3(); vel = new V3(); yaw = 0; pitch = 0; onGround = true; landV = 0;
  r = 0.35; h = 1.8; eye = 1.62; speed: number; speedMul = 1;
  hp: number; maxHp: number; aggro: number; dmgTaken: number; lastHurt = -1e9;
  downed = false; downT = 0; spectating = false; active = false; use = false; reviveP = 0; rescueP = 0; countScale = true; tempArmor = 0; tempArmorT = 0;
  av: HeroAvatar; look: PoseState = makePose();
  // ---- 联网（M5b）----
  slot = -1;              // 房间里的座位号
  netQ: Frame[] = [];     // 服务器：收到、还没执行的输入指令
  puppet = false;         // 客户端：位置和状态全部来自服务器快照，本地不跑物理
  ctl: Ctl = { kind: '', t: 0, v: new V3(), noGrav: false };   // 技能接管移动（服务器上不用：速度随指令一起来）
  netCk = 0;              // 服务器：这一步指令里的技能接管移动种类（2 = 盾冲，服务器据此结算撞到的敌人）
  constructor(hero: HeroId, slot: number, name: string) {
    const h = HEROES[hero];
    this.hero = hero; this.name = name; this.color = SLOT_COLORS[slot % SLOT_COLORS.length];
    this.speed = h.speed; this.hp = this.maxHp = h.hp; this.aggro = h.aggro; this.dmgTaken = h.dmgTaken;
    this.av = new HeroAvatar(hero, this.color);
  }
  /** 放到 at 附近的可走格子上（满血、站起来） */
  place(at: Vec3, yaw: number) {
    const c = nearestFree(...(cellOf(at.x, at.z) as [number, number]));
    this.pos.set(c[0] - NAV.ox + 0.5, 0, c[1] - NAV.oz + 0.5); this.pos.y = Math.max(at.y, floorAt(this.pos.x, this.pos.z, 0.3));
    this.vel.set(0, 0, 0); this.yaw = yaw; this.pitch = 0; this.onGround = true;
    this.hp = this.maxHp; this.downed = false; this.downT = 0; this.spectating = false; this.reviveP = 0; this.rescueP = 0; this.lastHurt = -1e9;
    this.look.act = ''; this.syncPose(); this.av.show(true); this.av.snap();
  }
  hurt(dmg: number, _from: Vec3) {
    if (!this.active || this.downed || this.spectating || this.hp <= 0 || game.mode !== 'play') return;
    if (this.puppet || net.god) { if (!this.puppet) this.av.hit(); return; }   // 联网：客户端不结算伤害；M5b 测试期间真人无敌
    const d = absorb(this, dmg * game.dmgMul * this.dmgTaken); if (d <= 0) { this.av.hit(); return; }
    this.hp -= d; this.lastHurt = performance.now(); this.av.hit(); remoteStats.hits++; remoteStats.dmg += d;
    netHooks.onHurt?.(this, d, _from);
    if (this.hp <= 0) {
      this.hp = 0; remoteStats.downs++;
      if (!hooks.actorDown(this)) this.spectate();   // 遭遇战：退出本局
    }
  }
  knock(dir: Vec3, force: number, up: number) { if (this.spectating || this.puppet) return; this.vel.x += dir.x * force; this.vel.z += dir.z * force; this.vel.y = Math.max(this.vel.y, up); this.onGround = false; }
  head(out: Vec3) { return this.av.headWorld(out); }
  spectate() { this.downed = false; this.spectating = true; this.hp = 0; this.av.show(false); remoteStats.deaths++; }
  standUp(frac: number) {
    this.downed = false; this.spectating = false; this.hp = this.maxHp * frac; this.reviveP = 0; this.rescueP = 0; this.lastHurt = performance.now(); remoteStats.revives++;
    burst(new V3(this.pos.x, this.pos.y + 1, this.pos.z), 24, [1, 4, 1.2], 3, 0.18, 0.6); Sfx.play('heal', panOf(this.pos), volOf(this.pos) * 0.7);
  }
  /** 执行一条指令 */
  step(f: Frame) {
    const c = f.cmd;
    this.yaw = c.yaw; this.pitch = c.pitch;
    this.use = c.use && !this.downed && !this.spectating;
    copyPose(this.look, f.look);
    this.netCk = c.ck;
    if (this.spectating) return;
    if (this.downed) { stepDowned(this, f.dt); return; }
    stepCmdBody(this, c, f.dt);   // 带移动修正（技能接管移动、速度倍率）：和发指令的客户端算的一样
    // 被动回血（和本机玩家一样：5 秒没受伤后每秒 25）
    if (this.hp < this.maxHp && performance.now() - this.lastHurt > 5000) this.hp = Math.min(this.maxHp, this.hp + 25 * f.dt);
  }
  /** 第三人称：位置、速度、朝向由自己的物理决定；武器 / 换弹 / 开火 / 动作来自指令附带的显示状态 */
  syncPose() {
    const P = this.av.pose;
    copyPose(P, this.look);
    P.pos.copy(this.pos); P.vel.copy(this.vel); P.yaw = this.yaw + Math.PI; P.pitch = this.pitch; P.onGround = this.onGround; P.landV = this.landV;
    if (P.act === 'downed' || P.act === 'revive') P.act = '';   // 这两个是本机玩家自己的状态，不复读
    if (this.downed) P.act = 'downed';
    else if (this.reviving) P.act = 'revive';
  }
  reviving = false;
}

// ---------- 镜像模式 ----------
const mir = {
  on: false, actor: null as RemoteActor | null, hero: '' as HeroId | '', delay: 150, dx: 2.5, dz: 0,
  queue: [] as Frame[], pool: [] as Frame[],
};
/** 当前所有远端角色（联网后这里是房间里的其他玩家） */
export const remotes: RemoteActor[] = [];
/**
 * 打开 / 关闭镜像分身。参数（都可省略）：
 *   delay：复读延迟毫秒（默认 150）；dx / dz：出发位置相对你（右 / 前，米，默认 2.5 / 0）；
 *   hero：分身用哪个英雄（默认和你一样）；scale：是否计入敌人按人数缩放（默认 true）
 * 例：__pulse.mirror() 开；再调一次关；__pulse.mirror({ hero: 'anvil', dz: 3 })；__pulse.mirror({ scale: false })
 */
export function mirror(opts: { delay?: number; dx?: number; dz?: number; hero?: HeroId; scale?: boolean; off?: boolean } = {}) {
  const noArgs = opts.dx === undefined && opts.dz === undefined && !opts.hero && opts.delay === undefined && opts.scale === undefined;
  if (opts.off || (mir.on && noArgs)) { stopMirror(); return 'mirror off'; }
  const hero = opts.hero || player.hero;
  if (!mir.actor || mir.hero !== hero) { if (mir.actor) dropRemote(mir.actor); mir.actor = new RemoteActor(hero, 1, '分身·' + HEROES[hero].name); mir.hero = hero; }
  mir.delay = opts.delay ?? mir.delay; mir.dx = opts.dx ?? mir.dx; mir.dz = opts.dz ?? mir.dz;
  const a = mir.actor; a.countScale = opts.scale ?? a.countScale;
  mir.on = true; mir.queue.length = 0;
  a.active = true; addActor(a); if (!remotes.includes(a)) remotes.push(a);
  placeNear(a, player.pos, player.yaw);
  hooks.refreshHud();
  return `mirror on：${HEROES[hero].name}，延迟 ${mir.delay}ms，出发偏移 (${mir.dx}, ${mir.dz})，${a.countScale ? '计入' : '不计入'}敌人缩放`;
}
/** 联网：把一个远端玩家加进本局（服务器上由指令驱动，客户端上是快照木偶） */
export function addRemote(a: RemoteActor) { a.active = true; addActor(a); if (!remotes.includes(a)) remotes.push(a); }
/** 联网：清掉所有远端玩家 */
export function clearRemotes() { for (const a of [...remotes]) dropRemote(a); mir.on = false; mir.actor = null; }
export function stopMirror() { mir.on = false; if (mir.actor) dropRemote(mir.actor); }
export function dropRemote(a: RemoteActor) { a.active = false; a.av.show(false); removeActor(a); const i = remotes.indexOf(a); if (i >= 0) remotes.splice(i, 1); }
function placeNear(a: RemoteActor, at: Vec3, yaw: number) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  a.place(new V3(at.x + rx * mir.dx + fx * mir.dz, at.y, at.z + rz * mir.dx + fz * mir.dz), yaw);
}
/** 开局 / 读档：远端角色回到 at 旁边、满血 */
export function resetRemotes(at: Vec3, yaw: number) { mir.queue.length = 0; for (const a of remotes) if (a.active) placeNear(a, at, yaw); }
/** 存档点：观战中的远端角色在 at 旁边复活 */
export function respawnRemote(a: RemoteActor, at: Vec3, yaw: number) { placeNear(a, at, yaw); }

/** 每步模拟（本机玩家移动之后）：记录本机指令，执行到期的指令 */
export function updateRemotes(dt: number) {
  // 联网服务器：执行每个远端玩家这一步收到的全部指令（每条用发送方自己的 dt）
  for (const a of remotes) if (a.netQ.length) { for (const f of a.netQ) a.step(f); a.netQ.length = 0; }
  if (!mir.on || !mir.actor) return;
  const now = performance.now();
  const f = mir.pool.pop() || { t: 0, dt: 0, cmd: makeCmd(), look: makePose() };
  f.t = now; f.dt = dt; Object.assign(f.cmd, localCmd); buildLocalPose(f.look);
  mir.queue.push(f);
  const a = mir.actor;
  while (mir.queue.length && mir.queue[0].t <= now - mir.delay) { const g = mir.queue.shift()!; a.step(g); mir.pool.push(g); }
}
/** 每帧（渲染前）：更新远端角色的第三人称模型 */
export function updateRemoteAvatars(dt: number) {
  for (const a of remotes) {
    if (!a.active) continue;
    const show = (game.mode === 'play' || game.mode === 'pause') && !a.spectating;
    a.av.show(show); if (!show) continue;
    a.syncPose(); if (game.mode === 'play') a.av.update(dt);
  }
}
export const mirrorState = mir;

// =====================================================================
// RemoteControl：快照插值（M5 用；M4 的镜像改成了上面的指令复读）
// =====================================================================
interface Snap { t: number; p: PoseState }
export class RemoteControl {
  avatar: HeroAvatar; buf: Snap[] = []; delay: number;
  constructor(hero: HeroId, slot = 1, delayMs = 100) { this.avatar = new HeroAvatar(hero, SLOT_COLORS[slot % SLOT_COLORS.length]); this.delay = delayMs; }
  push(t: number, p: PoseState) {
    const s = this.buf.length >= 40 ? this.buf.shift()! : { t: 0, p: makePose() };
    s.t = t; copyPose(s.p, p); this.buf.push(s);
  }
  update(now: number, dt: number) {
    const B = this.buf; if (!B.length) return;
    const tt = now - this.delay;
    while (B.length > 2 && B[1].t <= tt) B.shift();
    const a = B[0], b = B[1] || B[0], P = this.avatar.pose;
    const k = b.t > a.t ? Math.min(1, Math.max(0, (tt - a.t) / (b.t - a.t))) : 1;
    copyPose(P, a.p);
    P.pos.lerpVectors(a.p.pos, b.p.pos, k); P.vel.lerpVectors(a.p.vel, b.p.vel, k);
    P.yaw = a.p.yaw + wrapAngle(b.p.yaw - a.p.yaw) * k; P.pitch = lerp(a.p.pitch, b.p.pitch, k); P.ads = lerp(a.p.ads, b.p.ads, k);
    if (a.p.reload >= 0 && b.p.reload >= 0) P.reload = lerp(a.p.reload, b.p.reload, k);
    P.shot = b.p.shot; P.landV = k > 0.5 ? b.p.landV : a.p.landV;
    this.avatar.update(dt);
  }
  show(on: boolean) { this.avatar.show(on); if (!on) this.buf.length = 0; }
}
