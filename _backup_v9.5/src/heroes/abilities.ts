// 本机玩家的英雄技能：Shift 机动、F 战术、Q 终极 + 被动
// 每个技能都能拆成「谁、在哪、朝哪、何时」一个事件（见 lastCast），联网时由主机判定结果（M5）
import { V3, clamp, type Vec3 } from '../core/util';
import { camera } from '../core/render';
import { Sfx } from '../core/audio';
import { player, game, ult, buffs, camFx, hooks } from '../game/state';
import { moveInputDir, panOf, volOf } from '../game/player';
import { rayWorld, floorAt } from '../world/physics';
import { enemies, damageEnemy } from '../enemies/manager';
import { canSee } from '../enemies/common';
import { activateUlt, canUlt, turret } from '../ultimate/turret';
import { setLoadout, ws, weakMul } from '../weapons/system';
import { HEROES, type HeroDef, type HeroId } from './defs';
import { holdBarrier, dropBarrier, barrierActive, castDome, domeActive, dropBeacon, throwGrenade, empBurst, showRope, updateGear, clearGear, gearHooks, attachNano, resurrectFx, jetFx } from './gear';
import { actors, giveArmor, chestOf, type Actor } from '../game/actors';
import { stopBeam } from '../weapons/beam';
import { burst } from '../fx/effects';
import type { Enemy } from '../enemies/enemy';
import { net } from '../net/state';
let noAbT = 0;
/** 联机时按技能键：提示一下（每 4 秒最多一次） */
function netNoAbility() { const n = performance.now(); if (n - noAbT > 4000) { noAbT = n; hooks.feed('<em style="color:#ffb02a">联机测试版：技能在下一版开放</em>'); } }

const _v = new V3(), _v2 = new V3(), _d = new V3(), _eye = new V3();

/** 本机玩家的技能状态（HUD 读取） */
export const abil = {
  hero: HEROES.spark as HeroDef,
  mobCd: 0, tacCd: 0,
  tacHeld: false,                 // F 正按着（铁砧举盾）
  energy: 800, brokenT: 0, idleT: 0,   // 铁砧屏障能量；打空后 brokenT 秒恢复
  scanT: 10,                      // 渡鸦被动：下次自动扫描
  ultT: 0,                        // 持续型终极剩余时间（穹顶 / 解析），HUD 显示
  grapple: new V3(), grappleT: 0,
  chargeHit: new Set<Enemy>(),
  /** 第三人称动作（镜像 / 联网 / 过场用）：throw / shield / grapple / charge / dash */
  act: '' as string, actT: 0,
  lastCast: { key: '', t: 0, at: new V3(), dir: new V3() },
};
const keyDown = { tac: false };

/** 换英雄：生命、移速、武器、技能全部按英雄数据设置（每局开始时由 flow.resetGame 调用） */
export function applyHero(id: HeroId) {
  const h = abil.hero = HEROES[id] || HEROES.spark;
  player.hero = h.id; player.maxHp = h.hp; player.hp = h.hp; player.speed = h.speed; player.dmgTaken = h.dmgTaken; player.aggro = h.aggro;
  ult.cost = h.ult.cost; weakMul.v = h.passive.weakMul ?? 1;
  setLoadout(h.weapons);
  resetAbilities();
}
/** 冷却清零、技能物件全部收起（开局 / 读档） */
export function resetAbilities() {
  abil.mobCd = 0; abil.tacCd = 0; abil.tacHeld = false; keyDown.tac = false; abil.energy = abil.hero.tactical.energy ?? 0; abil.brokenT = 0; abil.idleT = 0;
  abil.scanT = 4; abil.ultT = 0; abil.act = ''; abil.actT = 0; abil.chargeHit.clear();
  player.ctl.kind = ''; player.speedMul = 1; buffs.weakUntil = 0;
  for (const a of actors) { a.tempArmor = 0; a.tempArmorT = 0; }
  stopBeam(); clearGear();
}
const canAct = () => game.mode === 'play' && !game.cine && !player.downed && !player.spectating && player.hp > 0;
function cast(key: string, at: Vec3, dir: Vec3) { const c = abil.lastCast; c.key = key; c.t = performance.now(); c.at.copy(at); c.dir.copy(dir); }
const fwdFlat = (out: Vec3) => out.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
const eyePos = (out: Vec3) => out.set(player.pos.x, player.pos.y + player.eye, player.pos.z);
const setAct = (a: string) => { abil.act = a; abil.actT = 0; };

// =====================================================================
// Shift：机动
// =====================================================================
export function useMobility() {
  if (net.role === 'client') { netNoAbility(); return false; }   // 联机测试版（M5b）：技能还没同步到服务器
  const h = abil.hero, m = h.mobility;
  if (!canAct() || abil.mobCd > 0 || player.ctl.kind) return false;
  if (h.id === 'spark') {
    // 脉冲冲刺：沿移动输入方向（没有输入就向前）6 米，空中也能用
    if (!moveInputDir(_d)) fwdFlat(_d);
    player.ctl.kind = 'dash'; player.ctl.t = 0; player.ctl.noGrav = true; player.ctl.v.copy(_d).multiplyScalar(m.dist / m.dur).setY(0);
    abil.mobCd = m.cd; setAct('dash'); cast('dash', player.pos, _d);
    camFx.kickV -= 1.5; Sfx.play('railReady', 0, 0.7);
    burst(_v.set(player.pos.x, player.pos.y + 1, player.pos.z), 20, [1.5, 4, 6], 3, 0.15, 0.35);
    return true;
  }
  if (h.id === 'anvil') {
    // 盾冲：向前冲撞，路上的敌人吃 60 伤害并被撞开；撞墙提前结束
    fwdFlat(_d);
    player.ctl.kind = 'charge'; player.ctl.t = 0; player.ctl.noGrav = false; player.ctl.v.copy(_d).multiplyScalar(m.dist / m.dur);
    abil.chargeHit.clear(); abil.mobCd = m.cd; setAct('charge'); cast('charge', player.pos, _d);
    Sfx.play('slamCharge', 0, 0.8);
    return true;
  }
  if (h.id === 'egret') {
    // 推进背包：先往上推 4 米，然后缓降；空中按移动键控制方向
    player.ctl.kind = 'jet'; player.ctl.t = 0; player.ctl.noGrav = true; player.onGround = false;
    player.ctl.v.set(player.vel.x, m.rise / m.riseT, player.vel.z);
    abil.mobCd = m.cd; setAct('jet'); cast('jet', player.pos, fwdFlat(_d));
    Sfx.play('jet', 0, 0.9);
    return true;
  }
  // 渡鸦 · 钩索：准星方向 30 米内要打到墙面 / 顶棚
  camera.getWorldDirection(_d);
  const r = rayWorld(camera.position, _d, m.range);
  if (!r.n || r.t >= m.range - 0.01 || r.t < 2) { Sfx.play('empty'); return false; }
  abil.grapple.copy(camera.position).addScaledVector(_d, r.t - 0.15);
  abil.grappleT = 0;
  player.ctl.kind = 'grapple'; player.ctl.t = 0; player.ctl.noGrav = true; player.onGround = false;
  abil.mobCd = m.cd; setAct('grapple'); cast('grapple', abil.grapple, _d);
  Sfx.play('rail', 0, 0.5);
  return true;
}
function updateMobility(dt: number) {
  const c = player.ctl, m = abil.hero.mobility;
  if (!c.kind) return;
  if (player.downed || game.mode !== 'play') { endCtl(); return; }
  if (c.kind === 'dash') {
    if (c.t >= m.dur) { player.vel.copy(c.v).normalize().multiplyScalar(7); endCtl(); }
  } else if (c.kind === 'charge') {
    // 撞上敌人：伤害 + 击退（Boss 只吃伤害）；被墙挡住（速度被碰撞清零）就停
    for (const e of enemies) {
      if (!e.alive || abil.chargeHit.has(e)) continue;
      e.aimPoint(_v); const dx = _v.x - player.pos.x, dz = _v.z - player.pos.z, d = Math.hypot(dx, dz);
      const reach = m.radius + (e.type.moveR ?? 0) + (e.type.boss ? 1 : 0);
      if (d > reach || Math.abs(_v.y - (player.pos.y + 1)) > (e.type.boss ? 8 : 2)) continue;
      abil.chargeHit.add(e);
      _d.set(dx, 0, dz).normalize();
      damageEnemy(e, m.dmg, false, _v, _d, 'player');
      if (!e.type.boss && !e.type.flying) e.vel.addScaledVector(_d, 9);
      camFx.shake = Math.max(camFx.shake, 0.45); Sfx.play('slam', panOf(e.pos), volOf(e.pos));
      burst(_v, 24, [1, 4, 5], 5, 0.18, 0.4);
    }
    const blocked = c.t > 0.05 && Math.hypot(player.vel.x, player.vel.z) < 1;
    if (c.t >= m.dur || blocked) { if (blocked) { camFx.shake = Math.max(camFx.shake, 0.4); Sfx.play('land'); } player.vel.multiplyScalar(0.2); endCtl(); }
  } else if (c.kind === 'jet') {
    // 上升段：匀速上升 riseT 秒；之后缓降（最快每秒 2.4 米），落地或 4 秒后结束
    const dir = moveInputDir(_d) ? _d : null;
    const hx = dir ? dir.x * m.drift : player.vel.x * 0.98, hz = dir ? dir.z * m.drift : player.vel.z * 0.98;
    c.v.x = hx; c.v.z = hz;
    if (c.t < m.riseT) c.v.y = m.rise / m.riseT;
    else c.v.y = Math.max(-m.glide, c.v.y - 22 * dt);
    jetFx(_v.set(player.pos.x + Math.sin(player.yaw) * 0.25, player.pos.y + 1.1, player.pos.z + Math.cos(player.yaw) * 0.25), c.t < m.riseT);
    if ((c.t > m.riseT && player.onGround) || c.t > 4) endCtl();
  } else if (c.kind === 'grapple') {
    eyePos(_eye); _d.copy(abil.grapple).sub(_eye); const dist = _d.length();
    c.v.copy(_d).divideScalar(Math.max(dist, 1e-3)).multiplyScalar(m.speed * Math.min(1, 0.5 + c.t * 3));
    showRope(_v.copy(camera.position).addScaledVector(_v2.set(-0.25, -0.25, 0).applyQuaternion(camera.quaternion), 1), abil.grapple);
    const stalled = c.t > 0.15 && player.vel.length() < 2;
    if (dist < 1.3 || c.t > 1.6 || stalled) {
      // 到了：保留一点惯性，挂在墙边时往上送一下，方便翻上平台
      player.vel.copy(c.v).multiplyScalar(0.3); player.vel.y = Math.max(player.vel.y, 4.5);
      endCtl();
    }
  }
}
function endCtl() { player.ctl.kind = ''; player.ctl.noGrav = false; showRope(null); if (abil.act === 'dash' || abil.act === 'charge' || abil.act === 'grapple' || abil.act === 'jet') abil.act = ''; }

// =====================================================================
// F：战术
// =====================================================================
export function tacticalDown() {
  keyDown.tac = true;
  if (net.role === 'client') { netNoAbility(); return false; }   // 联机测试版（M5b）：技能还没同步到服务器
  const h = abil.hero, t = h.tactical;
  if (!canAct()) return false;
  if (h.id === 'anvil') { if (abil.brokenT > 0 || abil.energy <= 0) { Sfx.play('empty'); return false; } abil.tacHeld = true; setAct('shield'); return true; }
  if (abil.tacCd > 0) return false;
  if (h.id === 'spark') {
    // EMP 手雷：从准星方向抛出，碰到敌人或 1.1 秒后爆开
    camera.getWorldDirection(_d);
    _v.copy(camera.position).addScaledVector(_d, 0.6);
    _v2.copy(_d).multiplyScalar(t.speed).addScaledVector(player.vel, 0.5); _v2.y += 3.2;
    throwGrenade(_v, _v2, t.fuse, (p) => applyEmp(p, t.radius, t.stun, t.shieldOff, t.dmg, 'player'));
    abil.tacCd = t.cd; setAct('throw'); cast('emp', _v, _d);
    return true;
  }
  if (h.id === 'egret') {
    // 纳米无人机：准星指着的队友（锥角 0.2）→ 离准星最近的队友（锥角 0.45）→ 自己
    const who = nanoTarget(t.range);
    giveArmor(who, t.armor, t.dur); attachNano(who, t.dur);
    abil.tacCd = t.cd; setAct('throw'); cast('nano', who.pos, fwdFlat(_d));
    hooks.feed(`<em style="color:#7fe0a8">✚ 纳米无人机</em> → ${who === (player as unknown as Actor) ? '自己' : who.name}（+${t.armor} 护甲）`);
    hooks.refreshHud();
    return true;
  }
  // 渡鸦 · 治疗信标：放在脚下
  dropBeacon(player.pos, t.dur, t.heal, player.pos.y);
  abil.tacCd = t.cd; setAct('throw'); cast('beacon', player.pos, fwdFlat(_d));
  hooks.feed('<em style="color:#9dff6a">✚ 治疗信标</em>');
  return true;
}
export function tacticalUp() { keyDown.tac = false; if (abil.tacHeld) { abil.tacHeld = false; dropBarrier('player'); if (abil.act === 'shield') abil.act = ''; } }

/** 纳米无人机的目标：先看准星正对着的，再看离准星最近的（都要在 range 米内、视线内），都没有就给自己 */
function nanoTarget(range: number): Actor {
  camera.getWorldDirection(_d); const eye = camera.position;
  let best: Actor | null = null, bs = 0.45;
  for (const a of actors) {
    if (a === (player as unknown as Actor) || !a.active || a.spectating || a.downed || a.hp <= 0) continue;
    chestOf(a, _v); _v2.copy(_v).sub(eye); const dist = _v2.length(); if (dist > range || dist < 0.3) continue;
    const ang = Math.acos(clamp(_v2.dot(_d) / dist, -1, 1)) - 0.4 / dist;
    if (ang < bs && canSee(eye, _v)) { bs = ang; best = a; }
  }
  return best || (player as unknown as Actor);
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
  if (n >= 2 && source === 'player') hooks.feed(`<em style="color:#58f3ff">⚡ EMP</em> 瘫痪 ${n} 个目标`);
  return n;
}
function updateTactical(dt: number) {
  const h = abil.hero, t = h.tactical;
  if (h.id !== 'anvil') return;
  // 铁砧屏障：按住 F 时屏障跟在身前 1.4 米，挡住能量弹、激光、火箭；被打掉的伤害扣能量
  if (abil.brokenT > 0) { abil.brokenT -= dt; if (abil.brokenT <= 0) { abil.energy = t.energy; Sfx.play('ultReady', 0, 0.4); } }
  const holding = abil.tacHeld && keyDown.tac && canAct() && abil.brokenT <= 0 && abil.energy > 0;
  if (holding) {
    fwdFlat(_d); _v.copy(player.pos).addScaledVector(_d, 1.4);
    holdBarrier(_v, _d, player.pos.y);
    abil.idleT = 0; player.speedMul = 0.65; ws.block = true;
    if (abil.act !== 'shield') setAct('shield');
  } else {
    if (abil.tacHeld) tacticalUp();
    abil.idleT += dt;
    if (abil.brokenT <= 0 && abil.idleT > t.delay) abil.energy = Math.min(t.energy, abil.energy + t.regen * dt);
  }
}
gearHooks.barrierDamaged = (dmg: number) => {
  const t = abil.hero.tactical; if (abil.hero.id !== 'anvil') return;
  abil.energy -= dmg * 2;   // 屏障按伤害的 2 倍扣能量（敌人伤害已经按难度缩放过）
  if (abil.energy <= 0) {
    abil.energy = 0; abil.brokenT = t.broken; tacticalUp();
    Sfx.play('shieldBreak', 0, 1); hooks.feed('<em style="color:#ff8a5a">屏障被打碎</em>　' + t.broken + ' 秒后恢复');
  }
};

// =====================================================================
// Q：终极
// =====================================================================
export function ultReadyFor() {
  if (ult.charge < ult.cost) return false;
  const id = abil.hero.id;
  if (id === 'spark') return turret.state === 'idle';
  return abil.ultT <= 0;
}
export function canUseUlt() { return canAct() && ultReadyFor() && (abil.hero.id !== 'spark' || canUlt()); }
export function useUlt() {
  if (net.role === 'client') { netNoAbility(); return false; }   // 联机测试版（M5b）：技能还没同步到服务器
  if (!canUseUlt()) return false;
  const h = abil.hero, u = h.ult;
  if (h.id === 'spark') return activateUlt();
  ult.charge = 0; game.ultsUsed++;
  if (h.id === 'egret') {
    // 复苏：15 米内倒地的队友立即站起；范围内所有人（包括自己）回满生命；观战的不算
    let up = 0, healed = 0;
    for (const a of actors) {
      if (!a.active || a.spectating || Math.hypot(a.pos.x - player.pos.x, a.pos.z - player.pos.z) > u.radius || Math.abs(a.pos.y - player.pos.y) > 6) continue;
      if (a.downed) { hooks.reviveActor(a, 1); if (!a.downed) up++; }
      if (!a.downed) { a.hp = a.maxHp; healed++; }
    }
    resurrectFx(player.pos, u.radius); cast('resurrect', player.pos, fwdFlat(_d));
    hooks.feed(`<em style="color:#7fe0a8">✚ 复苏</em> ${up ? `扶起 ${up} 人 · ` : ''}${healed} 人回满生命`);
    hooks.refreshHud();
    return true;
  }
  if (h.id === 'anvil') {
    castDome(_v.set(player.pos.x, player.pos.y, player.pos.z), u.radius, u.dur);
    abil.ultT = u.dur; cast('dome', player.pos, fwdFlat(_d));
    hooks.feed('<em style="color:#58f3ff">◉ 穹顶</em> 展开');
  } else {
    // 解析：50 米内全部敌人透视标记 10 秒，全队打弱点 ×1.5
    const now = performance.now(); let n = 0;
    for (const e of enemies) if (e.alive && e.pos.distanceTo(player.pos) < u.radius) { e.markedUntil = now + u.dur * 1000; n++; }
    buffs.weakUntil = now + u.dur * 1000; buffs.weakMul = u.weakMul;
    abil.ultT = u.dur; cast('analyze', player.pos, fwdFlat(_d));
    Sfx.play('lock', 0, 1); Sfx.play('ultReady', 0, 0.7);
    hooks.feed(`<em style="color:#4ee6c8">◈ 解析</em> 标记 ${n} 个目标 · 弱点伤害 ×${u.weakMul}`);
  }
  return true;
}

// =====================================================================
// 被动 + 每帧更新（main.ts 在玩家移动之前调用）
// =====================================================================
function updatePassive(dt: number) {
  const h = abil.hero;
  if (h.id === 'raven' && canAct()) {
    abil.scanT -= dt;
    if (abil.scanT <= 0) {
      abil.scanT = h.passive.every; eyePos(_eye); const now = performance.now(); let n = 0;
      for (const e of enemies) if (e.alive && !e.hidden && e.aimPoint(_v).distanceTo(_eye) < 50 && canSee(_eye, _v)) { e.markedUntil = Math.max(e.markedUntil, now + 6500); n++; }
      if (n >= 2) { Sfx.play('lock', 0, 0.4); hooks.feed(`<em style="color:#4ee6c8">◈ 鹰眼</em> 标记 ${n} 个目标`); }
    }
  }
}
export function updateAbilities(dt: number) {
  player.speedMul = 1; ws.block = false;
  abil.mobCd = Math.max(0, abil.mobCd - dt); abil.tacCd = Math.max(0, abil.tacCd - dt); abil.ultT = Math.max(0, abil.ultT - dt);
  if (abil.act) { abil.actT += dt; if ((abil.act === 'throw' && abil.actT > 0.55)) abil.act = ''; }
  updateMobility(dt); updateTactical(dt); updatePassive(dt);
  updateGear(dt);
  if (abil.hero.id === 'anvil' && abil.ultT > 0 && !domeActive()) abil.ultT = 0;
  // 铁砧转管预热时走得慢一点
  if (ws.spin > 0.05) player.speedMul *= 0.85;
}

/** HUD 用：两个技能的冷却进度 / 文字 */
export function abilityHud() {
  const h = abil.hero;
  const mob = { name: h.mobility.name, cd: abil.mobCd, max: h.mobility.cd, ready: abil.mobCd <= 0 && !player.ctl.kind };
  let tac: { name: string; cd: number; max: number; ready: boolean; bar?: number; on?: boolean };
  if (h.id === 'anvil') tac = { name: h.tactical.name, cd: abil.brokenT, max: h.tactical.broken, ready: abil.brokenT <= 0 && abil.energy > 0, bar: abil.energy / h.tactical.energy, on: barrierActive('player') };
  else tac = { name: h.tactical.name, cd: abil.tacCd, max: h.tactical.cd, ready: abil.tacCd <= 0 };
  return { mob, tac, ultName: h.ult.name, ultT: abil.ultT, ultMax: h.ult.dur ?? 0 };
}
export const heroName = () => abil.hero.name;
