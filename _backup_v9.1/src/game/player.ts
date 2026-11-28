// 玩家：移动 / 跳跃 / 碰撞 / 受伤 / 击退 / 被动回血
import { V3, clamp, damp, _Y, type Vec3 } from '../core/util';
import { $ } from '../core/util';
import { Sfx } from '../core/audio';
import { moveBody } from '../world/physics';
import { player, game, input, camFx, hooks } from './state';
import { vm } from '../weapons/vmstate';

const _fw = new V3(), _rt = new V3(), _wish = new V3(), _v = new V3();

/** 声音的左右声像与音量（按与玩家的相对位置） */
export const panOf = (p: Vec3) => { _v.set(p.x - player.pos.x, 0, p.z - player.pos.z).applyAxisAngle(_Y, -player.yaw); return clamp(_v.x / Math.max(4, _v.length()), -0.9, 0.9); };
export const volOf = (p: Vec3) => clamp(12 / (4 + p.distanceTo(player.pos)), 0.15, 1);
export const playerChest = (out: Vec3) => out.set(player.pos.x, player.pos.y + 1.15, player.pos.z);

export function updatePlayer(dt: number, adsHeld: boolean) {
  const k = input.keys;
  if (player.downed) { player.vel.x = damp(player.vel.x, 0, 10, dt); player.vel.z = damp(player.vel.z, 0, 10, dt); player.vel.y -= 22 * dt; moveBody(player.pos, player.vel, dt, player.r, player.h, player); return; }
  // 技能接管移动（冲刺 / 盾冲 / 钩索）：速度由技能模块每帧给出，照常做碰撞
  const c = player.ctl;
  if (c.kind) {
    c.t += dt;
    player.vel.x = c.v.x; player.vel.z = c.v.z;
    if (c.noGrav) player.vel.y = c.v.y; else player.vel.y -= 22 * dt;
    input.jumpReq = false; player.landV = 0;
    moveBody(player.pos, player.vel, dt, player.r, player.h, player);
    return;
  }
  let mx = (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0) + input.moveX, my = (k.KeyW ? 1 : 0) - (k.KeyS ? 1 : 0) + input.moveY;
  const l = Math.hypot(mx, my); if (l > 1) { mx /= l; my /= l; }
  _fw.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw)); _rt.set(Math.cos(player.yaw), 0, -Math.sin(player.yaw));
  const speed = (adsHeld ? (vm.scoped ? 2.6 : 3.4) : player.speed) * player.speedMul;
  _wish.copy(_fw).multiplyScalar(my * speed).addScaledVector(_rt, mx * speed);
  const acc = player.onGround ? 14 : 2.5;
  player.vel.x = damp(player.vel.x, _wish.x, acc, dt); player.vel.z = damp(player.vel.z, _wish.z, acc, dt);
  if ((k.Space || input.jumpReq) && player.onGround) { player.vel.y = 7.8; player.onGround = false; }
  input.jumpReq = false;
  player.vel.y -= 22 * dt;
  const wasGround = player.onGround; player.landV = 0;
  moveBody(player.pos, player.vel, dt, player.r, player.h, player);
  if (!wasGround && player.onGround && player.landV < -4) { vm.landV -= Math.min(-player.landV, 14) * 0.5; Sfx.play('land'); }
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
  if (game.mode !== 'play' || player.hp <= 0 || player.downed) return;
  dmg *= game.dmgMul * player.dmgTaken;
  player.hp -= dmg; game.dmgTaken += dmg; player.lastHurt = performance.now();
  camFx.shake = Math.max(camFx.shake, 0.35); $('hurt').style.opacity = '0.75';
  Sfx.play('hurt');
  // 受击方向指示
  const dx = from.x - player.pos.x, dz = from.z - player.pos.z, ang = Math.atan2(-dx, -dz) - player.yaw;
  const el = document.createElement('i'); el.style.transform = `rotate(${-ang}rad)`; $('dmg').appendChild(el); setTimeout(() => el.remove(), 900);
  hooks.refreshHud();
  if (player.hp <= 0) { player.hp = 0; if (!hooks.playerDown()) hooks.endGame(false); }
}
/** 击退：水平推开 + 上抛 */
export function knockback(dir: Vec3, force: number, up: number) {
  player.vel.x += dir.x * force; player.vel.z += dir.z * force; player.vel.y = Math.max(player.vel.y, up); player.onGround = false;
}
/** 被动回血：5 秒未受伤后开始，每秒 25 点 */
export function updateRegen(dt: number) {
  if (player.hp > 0 && !player.downed && player.hp < player.maxHp && performance.now() - player.lastHurt > 5000) {
    const before = Math.ceil(player.hp); player.hp = Math.min(player.maxHp, player.hp + 25 * dt);
    if (Math.ceil(player.hp) !== before) hooks.refreshHud();
  }
}
export function resetPlayer(start: Vec3, yaw: number) {
  player.pos.copy(start); player.vel.set(0, 0, 0); player.yaw = yaw; player.pitch = 0; player.hp = player.maxHp; player.lastHurt = -1e9; player.downed = false; player.downT = 0;
  player.ctl.kind = ''; player.speedMul = 1;
}
