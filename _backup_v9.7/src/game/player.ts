// 玩家：移动 / 跳跃 / 碰撞 / 受伤 / 击退 / 被动回血
// M4：移动物理拆成 stepBody（本机玩家和远端角色共用同一套，远端角色由「输入指令」驱动，见 heroes/control/remote.ts）
import { V3, clamp, damp, _Y, type Vec3 } from '../core/util';
import { $ } from '../core/util';
import { Sfx } from '../core/audio';
import { moveBody } from '../world/physics';
import { player, game, input, camFx, hooks, type CtlKind } from './state';
import { vm } from '../weapons/vmstate';
import { absorb } from './actors';
import { net, netHooks } from '../net/state';

const _fw = new V3(), _rt = new V3(), _wish = new V3(), _v = new V3();

/** 声音的左右声像与音量（按与本机玩家——也就是听者——的相对位置） */
export const panOf = (p: Vec3) => { _v.set(p.x - player.pos.x, 0, p.z - player.pos.z).applyAxisAngle(_Y, -player.yaw); return clamp(_v.x / Math.max(4, _v.length()), -0.9, 0.9); };
export const volOf = (p: Vec3) => clamp(12 / (4 + p.distanceTo(player.pos)), 0.15, 1);
export const playerChest = (out: Vec3) => out.set(player.pos.x, player.pos.y + 1.15, player.pos.z);

/**
 * 一个角色这一步的输入指令：移动（-1~1）、跳跃、视角、互动、开镜、开火 —— 也是联网时客户端要发给主机的东西
 * M5c：再带上这一步的「移动修正」，服务器照着走就和客户端算的一模一样，不用在服务器上重新模拟技能：
 *   sm 速度倍率（举盾 / 转管减速）；ck 技能接管移动（0 无，1 冲刺，2 盾冲，3 钩索，4 推进背包）+ cv 这一步的速度 + ng 无重力；
 *   ov 技能在这一步之前改过速度（冲刺结束、钩索到达…）：先把速度设成 ovx/ovy/ovz
 * M5d：pu 外力推动（Boss 的引力脉冲）：这一步先按 pvx/pvz 推一下（做碰撞）。联网时由客户端决定、随指令发给服务器，两边推得一样
 */
export interface MoveCmd {
  mx: number; my: number; jump: boolean; yaw: number; pitch: number; use: boolean; ads: boolean; scoped: boolean; fire: boolean;
  sm: number; ck: number; cvx: number; cvy: number; cvz: number; ng: boolean; ov: boolean; ovx: number; ovy: number; ovz: number;
  pu: boolean; pvx: number; pvz: number;
}
export const makeCmd = (): MoveCmd => ({ mx: 0, my: 0, jump: false, yaw: 0, pitch: 0, use: false, ads: false, scoped: false, fire: false, sm: 1, ck: 0, cvx: 0, cvy: 0, cvz: 0, ng: false, ov: false, ovx: 0, ovy: 0, ovz: 0, pu: false, pvx: 0, pvz: 0 });
export const CTL_CODE: Record<CtlKind, number> = { '': 0, dash: 1, charge: 2, grapple: 3, jet: 4 };
/** 有物理、能被技能接管移动的身体（本机玩家 / 远端玩家） */
export interface CmdBody extends BodyState { downed: boolean; spectating: boolean }
/**
 * 按一条带移动修正的指令走一步（服务器执行远端玩家的指令、客户端校正时重放都用它）：
 * 倒地 / 观战 → 技能接管移动 → 正常移动。和本机玩家边玩边走（stepPlayerCmd）算出来的完全一样
 */
export function stepCmdBody(b: CmdBody, c: MoveCmd, dt: number) {
  if (b.spectating) { b.vel.set(0, 0, 0); return false; }
  if (b.downed) { stepDowned(b, dt); return false; }
  if (c.pu) applyPush(b, c.pvx, c.pvz, dt);
  if (c.ov) b.vel.set(c.ovx, c.ovy, c.ovz);
  b.speedMul = c.sm;
  if (c.ck) {
    b.vel.x = c.cvx; b.vel.z = c.cvz;
    if (c.ng) b.vel.y = c.cvy; else b.vel.y -= 22 * dt;
    b.landV = 0;
    moveBody(b.pos, b.vel, dt, b.r, b.h, b);
    return false;
  }
  return stepBody(b, c, dt);
}
/** 有物理的角色（本机玩家 / 远端角色） */
export interface BodyState { pos: Vec3; vel: Vec3; yaw: number; onGround: boolean; landV: number; r: number; h: number; speed: number; speedMul: number }
/** 按输入指令走一步：加速、跳跃、重力、碰撞（含上台阶）。返回是否刚落地（落地速度在 b.landV） */
export function stepBody(b: BodyState, c: MoveCmd, dt: number) {
  let mx = c.mx, my = c.my;
  const l = Math.hypot(mx, my); if (l > 1) { mx /= l; my /= l; }
  _fw.set(-Math.sin(b.yaw), 0, -Math.cos(b.yaw)); _rt.set(Math.cos(b.yaw), 0, -Math.sin(b.yaw));
  const speed = (c.ads ? (c.scoped ? 2.6 : 3.4) : b.speed) * b.speedMul;
  _wish.copy(_fw).multiplyScalar(my * speed).addScaledVector(_rt, mx * speed);
  const acc = b.onGround ? 14 : 2.5;
  b.vel.x = damp(b.vel.x, _wish.x, acc, dt); b.vel.z = damp(b.vel.z, _wish.z, acc, dt);
  if (c.jump && b.onGround) { b.vel.y = 7.8; b.onGround = false; }
  b.vel.y -= 22 * dt;
  const wasGround = b.onGround; b.landV = 0;
  moveBody(b.pos, b.vel, dt, b.r, b.h, b);
  return !wasGround && b.onGround;
}
/** 外力推动一步（做碰撞；不改速度） */
const _pv = new V3();
function applyPush(b: BodyState, vx: number, vz: number, dt: number) { moveBody(b.pos, _pv.set(vx, 0, vz), dt, b.r, b.h, { onGround: b.onGround, landV: 0 }); }
/** 本机玩家下一步要吃的外力（联网客户端用：随下一条指令发给服务器） */
export const extPush = { on: false, x: 0, z: 0 };
/**
 * 外力推动一个角色（Boss 的引力脉冲每步调用）：
 *   单机：直接推
 *   联网客户端：只推本机玩家，而且不马上推 —— 记下来，下一步放进指令里推（服务器照着推，两边一样）；别的角色的位置听服务器的
 *   联网服务器：真人（房主和远端玩家）的推动来自他们的指令，这里不推；AI 队友照推
 */
export function pushBody(b: BodyState & { kind?: string }, vx: number, vz: number, dt: number) {
  if (net.role === 'client') { if (b === (player as unknown)) { extPush.on = true; extPush.x = vx; extPush.z = vz; } return; }
  if (net.role === 'server' && b.kind !== 'ai') return;
  applyPush(b, vx, vz, dt);
}
/** 倒地时：原地减速、只受重力 */
export function stepDowned(b: BodyState, dt: number) {
  b.vel.x = damp(b.vel.x, 0, 10, dt); b.vel.z = damp(b.vel.z, 0, 10, dt); b.vel.y -= 22 * dt; b.landV = 0;
  moveBody(b.pos, b.vel, dt, b.r, b.h, b);
}

/** 本机玩家这一步的原始输入（倒地、观战时也照样记录：镜像分身会复读它） */
export const localCmd: MoveCmd = makeCmd();
function readInput(adsHeld: boolean) {
  const k = input.keys, c = localCmd;
  c.mx = (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0) + input.moveX; c.my = (k.KeyW ? 1 : 0) - (k.KeyS ? 1 : 0) + input.moveY;
  c.jump = !!(k.Space || input.jumpReq); c.yaw = player.yaw; c.pitch = player.pitch;
  c.use = !!(k.KeyE || input.use); c.ads = adsHeld; c.scoped = vm.scoped; c.fire = false;
  // 外力推动（上一步 Boss 的引力脉冲记下来的）：放进这一步的指令
  c.pu = extPush.on; c.pvx = extPush.x; c.pvz = extPush.z; extPush.on = false; extPush.x = extPush.z = 0;
  // 移动修正（技能模块在这一步之前已经设好了）：联网时一起发给服务器
  const ctl = player.ctl; c.sm = player.speedMul; c.ck = CTL_CODE[ctl.kind]; c.cvx = ctl.v.x; c.cvy = ctl.v.y; c.cvz = ctl.v.z; c.ng = ctl.noGrav; c.ov = false;
  return c;
}

export function updatePlayer(dt: number, adsHeld: boolean) {
  // 联网服务器：本机玩家（房主）由收到的输入指令驱动，每条指令用发送方自己的 dt 走一步（和客户端的预测完全一样）
  if (netHooks.drivePlayer) { netHooks.drivePlayer(dt); return; }
  const c = readInput(adsHeld);
  input.jumpReq = false;
  const sdt = netHooks.prepCmd ? netHooks.prepCmd(c, dt) : dt;   // 联网客户端：先量化（和发给服务器的完全一样）
  stepPlayerCmd(c, sdt);
  netHooks.afterPlayer?.(c, sdt);   // 联网客户端：记下这一步的指令（发给服务器；服务器校正时用来重放）
}
/**
 * 按一条指令让本机玩家走一步：倒地 / 观战 / 技能接管移动 / 正常移动
 * quiet：联网时服务器执行房主的指令、客户端校正时重放 —— 移动修正全部从指令里取（stepCmdBody），不播脚步、落地声
 */
export function stepPlayerCmd(c: MoveCmd, dt: number, quiet = false) {
  player.use = c.use && !player.downed && !player.spectating;
  if (quiet) { stepCmdBody(player, c, dt); return; }
  if (player.spectating) { player.vel.set(0, 0, 0); return; }   // 观战：身体不在场
  if (player.downed) { stepDowned(player, dt); return; }
  if (c.pu) applyPush(player, c.pvx, c.pvz, dt);
  // 技能接管移动（冲刺 / 盾冲 / 钩索）：速度由技能模块每帧给出，照常做碰撞
  const ctl = player.ctl;
  if (ctl.kind) {
    ctl.t += dt;
    player.vel.x = ctl.v.x; player.vel.z = ctl.v.z;
    if (ctl.noGrav) player.vel.y = ctl.v.y; else player.vel.y -= 22 * dt;
    player.landV = 0;
    moveBody(player.pos, player.vel, dt, player.r, player.h, player);
    return;
  }
  const landed = stepBody(player, c, dt);
  if (landed && player.landV < -4) { vm.landV -= Math.min(-player.landV, 14) * 0.5; Sfx.play('land'); }
  const spd = Math.hypot(player.vel.x, player.vel.z);
  if (player.onGround && spd > 1.5) { player.stepT -= dt * spd / 5.5; if (player.stepT <= 0) { player.stepT = 0.38; Sfx.play('step'); } }
}
/** 当前的移动输入方向（世界坐标，水平单位向量；没有输入时返回 false） */
export function moveInputDir(out: Vec3) {
  const k = input.keys;
  const mx = (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0) + input.moveX, my = (k.KeyW ? 1 : 0) - (k.KeyS ? 1 : 0) + input.moveY;
  if (Math.hypot(mx, my) < 0.2) return false;
  _fw.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw)); _rt.set(Math.cos(player.yaw), 0, -Math.sin(player.yaw));
  out.copy(_fw).multiplyScalar(my).addScaledVector(_rt, mx).normalize();
  return true;
}

export function hurtPlayer(dmg: number, from: Vec3) {
  if (game.mode !== 'play' || player.hp <= 0 || player.downed || player.spectating) return;
  if (net.role === 'client' || net.god) return;   // 联网：伤害只由服务器结算（客户端收到「受伤」事件再播画面效果）；--god 测试时真人无敌
  dmg = absorb(player as any, dmg * game.dmgMul * player.dmgTaken);   // 临时护甲先吸收
  camFx.shake = Math.max(camFx.shake, 0.2);
  if (dmg <= 0) { hooks.refreshHud(); return; }
  player.hp -= dmg; game.dmgTaken += dmg; player.lastHurt = performance.now();
  hurtFx(dmg, from);
  netHooks.onHurt?.(player as any, dmg, from);   // 联网服务器：告诉这个玩家的客户端
  if (player.hp <= 0) { player.hp = 0; if (!hooks.actorDown(player as any)) hooks.endGame(false); }
}
/** 受伤的画面效果：震屏、红屏、受击方向指示、音效（联网客户端收到服务器的受伤事件时也调用它） */
export function hurtFx(_dmg: number, from: { x: number; z: number }) {
  camFx.shake = Math.max(camFx.shake, 0.35); $('hurt').style.opacity = '0.75';
  Sfx.play('hurt');
  const dx = from.x - player.pos.x, dz = from.z - player.pos.z, ang = Math.atan2(-dx, -dz) - player.yaw;
  const el = document.createElement('i'); el.style.transform = `rotate(${-ang}rad)`; $('dmg').appendChild(el); setTimeout(() => el.remove(), 900);
  hooks.refreshHud();
}
/** 击退：水平推开 + 上抛 */
export function knockback(dir: Vec3, force: number, up: number) {
  if (player.spectating || net.role === 'client') return;   // 联网客户端：击退以服务器为准（校正时会被拉到服务器的位置）
  player.vel.x += dir.x * force; player.vel.z += dir.z * force; player.vel.y = Math.max(player.vel.y, up); player.onGround = false;
}
player.hurt = hurtPlayer; player.knock = knockback;
/** 被动回血：5 秒未受伤后开始，每秒 25 点（远端角色在 remote.ts 里同样回血） */
export function updateRegen(dt: number) {
  if (player.hp > 0 && !player.downed && !player.spectating && player.hp < player.maxHp && performance.now() - player.lastHurt > 5000) {
    const before = Math.ceil(player.hp); player.hp = Math.min(player.maxHp, player.hp + 25 * dt);
    if (Math.ceil(player.hp) !== before) hooks.refreshHud();
  }
}
export function resetPlayer(start: Vec3, yaw: number) {
  player.pos.copy(start); player.vel.set(0, 0, 0); player.yaw = yaw; player.pitch = 0; player.hp = player.maxHp; player.lastHurt = -1e9; player.downed = false; player.downT = 0;
  player.ctl.kind = ''; player.speedMul = 1; player.spectating = false; player.reviveP = 0; player.rescueP = 0;
  document.body.classList.remove('downed', 'spectating');
}
