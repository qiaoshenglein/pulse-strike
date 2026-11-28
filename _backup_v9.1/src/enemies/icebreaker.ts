// 小 Boss：破冰者（第 3 章，北境研究站机库）
// 招式（都有 0.7~1.2 秒的形状预警）：
//  - 跺地冲击波：脚下红圈预警 → 圆环向外扩散到 13m；跳起来（离地）就能躲开
//  - 冲锋：地面红色长条指明方向 → 以 17m/s 冲刺；往侧面闪避。撞墙会眩晕 2 秒（绕后打散热口的好时机）
//  - 加农炮齐射：炮口逐渐变亮 → 扇形 5 发（第二阶段 7 发）
// 弱点：背部散热口 ×3；正面冲撞铲 ×0.3。血量低于 50% 进入第二阶段：更快、更凶，并呼叫 2 架无人机
import * as THREE from 'three';
import { V3, clamp, damp, rand, wrapAngle, smooth, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { Sfx } from '../core/audio';
import { player, camFx, hooks, allyList } from '../game/state';
import { panOf, volOf, hurtPlayer, knockback } from '../game/player';
import { moveBody, floorAt } from '../world/physics';
import { explosion, burst, emit } from '../fx/effects';
import { canSee, fireOrb } from './common';
import { spawnRef } from './registry';
import type { Enemy, EnemyType } from './enemy';

const _v = new V3(), _v2 = new V3(), _d = new V3(), _mz = new V3(), _eye = new V3();
const MUZ = new V3(1.25, 2.35, 1.9);
// 预警用普通混合 + 饱和红：加法混合叠在浅色机库地面/雪地上会被洗成粉白（离线渲染 cmp_tele_v0v1.png），普通混合在亮/暗地面上都保持红色
const redMat = () => new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 0.1, 0.05), transparent: true, opacity: 0, blending: THREE.NormalBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });

function vis(e: Enemy) { return (e as any).tele as { ring: THREE.Mesh; wave: THREE.Mesh; line: THREE.Mesh; muz: THREE.Mesh }; }

export const ICEBREAKER: EnemyType = {
  id: 'icebreaker', name: '破冰者', model: 'icebreaker', hp: 5200, boss: true, aimY: 2.7, cullR: 4.5, moveR: 1.25,
  colors: { paint: 0xd9dde2, accent: 0xd8382f, dark: 0x2a2e35, metal: 0xa0a8b2 }, glow: 0xff5a2a, visor: 0xff4a2a, outline: 0xc4161c,
  hierarchy: { hips: '', legL: 'hips', legR: 'hips', torso: 'hips', head: 'torso', armL: 'torso', armR: 'torso' },
  hits: [
    // 正面装甲 ×0.75，背部散热口 ×3（弱点），冲撞铲 ×0.3
    { g: 'head', c: [0, 3.6, 0.45], r: 0.36, head: true },
    { g: 'torso', c: [-0.5, 2.8, 0.05], r: 0.66, crit: 0.75 },
    { g: 'torso', c: [0.5, 2.8, 0.05], r: 0.66, crit: 0.75 },
    { g: 'torso', c: [0, 2.95, 0.62], r: 0.42, crit: 0.75 },
    { g: 'torso', c: [-1.18, 3.28, 0], r: 0.44 },
    { g: 'torso', c: [1.18, 3.28, 0], r: 0.44 },
    { g: 'hips', c: [0, 1.9, 0], r: 0.58, crit: 0.75 },
    { g: 'legL', c: [-0.68, 1.42, 0.22], r: 0.38 },
    { g: 'legL', c: [-0.7, 0.68, 0.14], r: 0.34 },
    { g: 'legL', c: [-0.7, 0.16, 0.12], r: 0.3 },
    { g: 'legL', c: [-0.7, 0.14, 0.55], r: 0.22 },
    { g: 'legR', c: [0.68, 1.42, 0.22], r: 0.38 },
    { g: 'legR', c: [0.7, 0.68, 0.14], r: 0.34 },
    { g: 'legR', c: [0.7, 0.16, 0.12], r: 0.3 },
    { g: 'legR', c: [0.7, 0.14, 0.55], r: 0.22 },
    { g: 'torso', c: [0, 2.85, -0.82], r: 0.46, crit: 3 },
    { g: 'armL', c: [-1.05, 2.0, 1.02], r: 0.6, crit: 0.3 },
    { g: 'armL', c: [-1.05, 1.3, 1.16], r: 0.56, crit: 0.3 },
    { g: 'armR', c: [1.25, 2.35, 1.15], r: 0.34 },
    { g: 'armR', c: [1.25, 2.45, 0.5], r: 0.36 },
  ],
  build(e) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.7, 1, 64), redMat()); ring.rotation.x = -Math.PI / 2; ring.visible = false; scene.add(ring);
    const wm = redMat(); wm.color.setRGB(2.4, 0.35, 0.08);   // 普通混合下的橙红冲击波（原 6,2.2,0.6 叠加后近似白墙）
    const wave = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.7, 64, 1, true), wm); wave.visible = false; scene.add(wave);
    // 宽 4.6m = 冲锋撞击判定直径（pd < 2.3m）；两侧 0.25m 亮边、中间 55% 亮度（顶点色，无贴图、无额外网格）
    const lg = new THREE.PlaneGeometry(1, 1, 5, 1), XS = [-2.3, -2.05, -1.95, 1.95, 2.05, 2.3], KS = [1, 1, 0.55, 0.55, 1, 1];
    const lp = lg.attributes.position, lc = new Float32Array(lp.count * 3);
    for (let i = 0; i < lp.count; i++) { const c = i % 6; lp.setX(i, XS[c]); lc[i * 3] = lc[i * 3 + 1] = lc[i * 3 + 2] = KS[c]; }
    lg.setAttribute('color', new THREE.BufferAttribute(lc, 3));
    lg.translate(0, 0.5, 0); lg.rotateX(-Math.PI / 2);   // 从原点沿 -Z 延伸
    const lm = redMat(); lm.vertexColors = true;
    const line = new THREE.Mesh(lg, lm); line.visible = false; scene.add(line);
    // 炮口蓄力光球：挂在右臂（随炮管瞄准），只在炮击蓄力/齐射时显示；不是光源，不触发材质重编译
    const muz = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 1.6, 0.4), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    muz.position.copy(MUZ).sub(e.pivots.armR); muz.visible = false; e.parts.armR.add(muz);
    (e as any).tele = { ring, wave, line, muz };
  },
  spawn(e) {
    Object.assign(e.ai, { state: 'intro', t: 0, atkT: 2.5, p2: false, dir: new V3(), hit: new Set(), waveR: 0, salvo: 0, salvoT: 0, phase: 0, step: 0 });
    e.yaw = Math.atan2(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
    const T = vis(e); T.ring.visible = T.wave.visible = T.line.visible = false;
  },
  update(e, dt) {
    const A = e.ai, T = vis(e), now = performance.now();
    A.t += dt;
    // 目标：玩家（倒地时转向最近的队友）
    let tp: Vec3 = player.pos;
    if (player.downed) { const al = allyList().filter(a => a.kind === 'ally'); if (al.length) tp = al[0].ground || al[0].pos; }
    const toX = tp.x - e.pos.x, toZ = tp.z - e.pos.z, dist = Math.hypot(toX, toZ), aimYaw = Math.atan2(toX, toZ);
    const p2 = A.p2, spd = p2 ? 2.7 : 2.0;
    _eye.set(e.pos.x, e.pos.y + 3.4, e.pos.z);
    const los = canSee(_eye, _v.set(tp.x, tp.y + 1.2, tp.z));
    // 第二阶段
    if (!A.p2 && e.hp < e.maxHp * 0.5) {
      A.p2 = true; A.state = 'roar'; A.t = 0;
      hooks.callout('bossPhase2');
      for (let k = 0; k < 2; k++) spawnRef.fn?.('drone', new V3(e.pos.x + (k ? 8 : -8), 8, e.pos.z - 6));
      Sfx.play('slamCharge', panOf(e.pos), 1); camFx.shake = Math.max(camFx.shake, 0.4);
    }
    const desired = _d.set(0, 0, 0); let turn = 1.6;
    const hide = () => { T.ring.visible = false; T.line.visible = false; };
    switch (A.state) {
      case 'intro': if (A.t > 1.6) { A.state = 'walk'; A.t = 0; } break;
      case 'roar': turn = 0; if (A.t > 1.4) { A.state = 'walk'; A.t = 0; A.atkT = 0.8; } break;
      case 'walk': {
        if (dist > 5) desired.set(toX, 0, toZ).normalize().multiplyScalar(spd);
        A.atkT -= dt;
        if (A.atkT <= 0) {
          if (dist < 10) { A.state = 'stompWind'; Sfx.play('slamCharge', panOf(e.pos), volOf(e.pos)); hooks.callout('bossStomp'); }
          else if (dist < 30 && los && rand() < 0.7) {
            A.state = 'chargeWind'; A.dir.set(toX, 0, toZ).normalize(); Sfx.play('lock', panOf(e.pos), volOf(e.pos)); hooks.callout('bossCharge');
          } else { A.state = 'cannonWind'; Sfx.play('charge', panOf(e.pos), volOf(e.pos)); }
          A.t = 0;
        }
        break;
      }
      case 'stompWind': {
        turn = 0; const W = p2 ? 0.7 : 0.9, k = A.t / W;
        T.ring.visible = true; T.ring.position.set(e.pos.x, floorAt(e.pos.x, e.pos.z) + 0.05, e.pos.z); T.ring.scale.setScalar(1.5 + k * 1.5);
        (T.ring.material as THREE.MeshBasicMaterial).opacity = 0.4 + 0.5 * Math.abs(Math.sin(A.t * 14));
        if (A.t >= W) {
          hide(); A.state = 'stomp'; A.t = 0; A.waveR = 1.5; A.hit = new Set();
          Sfx.play('slam', panOf(e.pos), 1); burst(_v.set(e.pos.x, 0.3, e.pos.z), 50, [5, 2, 0.6], 10, 0.4, 0.6, 6);
          const pd = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z); camFx.shake = Math.max(camFx.shake, clamp(0.8 - pd * 0.04, 0.1, 0.7));
        }
        break;
      }
      case 'stomp': {
        turn = 0; A.waveR += dt * 13;
        T.wave.visible = true; T.wave.position.set(e.pos.x, floorAt(e.pos.x, e.pos.z) + 0.35, e.pos.z); T.wave.scale.set(A.waveR, 1, A.waveR);
        (T.wave.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.5 * (1 - A.waveR / 13);   // 扫到 13m 边缘仍保留 0.35
        // 圆环扫过时，站在地面上的单位受伤（跳起来可以躲开）
        const pd = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
        const grounded = player.pos.y - floorAt(player.pos.x, player.pos.z) < 0.35;
        if (!A.hit.has('p') && Math.abs(pd - A.waveR) < 0.9 && grounded) { A.hit.add('p'); hurtPlayer(30, e.pos); knockback(_v.set(player.pos.x - e.pos.x, 0, player.pos.z - e.pos.z).normalize(), 6, 4); }
        for (const a of allyList()) if (a.kind === 'ally' && !A.hit.has(a)) { const g = a.ground || a.pos; if (Math.abs(Math.hypot(g.x - e.pos.x, g.z - e.pos.z) - A.waveR) < 0.9) { A.hit.add(a); a.hurt(30, e.pos); } }
        if (A.waveR >= 13) { T.wave.visible = false; A.state = 'recover'; A.t = 0; }
        break;
      }
      case 'chargeWind': {
        const W = p2 ? 0.9 : 1.2, k = A.t / W;
        // 预警期间缓慢修正方向，最后 0.3 秒锁死
        if (A.t < W - 0.3) { _v.set(toX, 0, toZ).normalize(); A.dir.lerp(_v, 1 - Math.exp(-3 * dt)).normalize(); }
        e.yaw = Math.atan2(A.dir.x, A.dir.z); turn = 0;
        T.line.visible = true; T.line.position.set(e.pos.x, floorAt(e.pos.x, e.pos.z) + 0.06, e.pos.z);
        T.line.rotation.set(0, e.yaw + Math.PI, 0); T.line.scale.set(1, 1, 24 * smooth(k * 2));
        (T.line.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.45 * Math.abs(Math.sin(A.t * 12));
        if (A.t >= W) { hide(); A.state = 'charge'; A.t = 0; A.hit = new Set(); A.lastX = e.pos.x; A.lastZ = e.pos.z; Sfx.play('slam', panOf(e.pos), volOf(e.pos) * 0.6); }
        break;
      }
      case 'charge': {
        turn = 0;
        e.vel.set(A.dir.x * 17, 0, A.dir.z * 17);
        const st = { onGround: true, landV: 0 }; e.pos.y = 0; moveBody(e.pos, e.vel, dt, 1.25, 4.2, st);
        e.pos.y = floorAt(e.pos.x, e.pos.z, 1);
        const moved = Math.hypot(e.pos.x - A.lastX, e.pos.z - A.lastZ); A.lastX = e.pos.x; A.lastZ = e.pos.z;
        if (rand() < 0.8) emit(_v.set(e.pos.x + (rand() - .5) * 2, 0.2, e.pos.z + (rand() - .5) * 2), _v2.set(-A.dir.x * 3, 1 + rand(), -A.dir.z * 3), 0.5, 0.4, 0.8, [0.9, 0.9, 1], 2, 2);
        // 撞到单位
        const pd = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
        if (!A.hit.has('p') && pd < 2.3) {
          A.hit.add('p'); hurtPlayer(45, e.pos);
          const side = Math.sign((player.pos.x - e.pos.x) * A.dir.z - (player.pos.z - e.pos.z) * A.dir.x) || 1;
          knockback(_v.set(A.dir.x + A.dir.z * side, 0, A.dir.z - A.dir.x * side).normalize(), 12, 6);
        }
        for (const a of allyList()) if (a.kind === 'ally' && !A.hit.has(a)) { const g = a.ground || a.pos; if (Math.hypot(g.x - e.pos.x, g.z - e.pos.z) < 2.3) { A.hit.add(a); a.hurt(45, e.pos); } }
        // 撞墙：眩晕（moveBody 把速度清零即说明被挡住）
        if (A.t > 0.15 && moved < 17 * dt * 0.35) {
          A.state = 'stunned'; A.t = 0; e.vel.set(0, 0, 0); Sfx.play('boom', panOf(e.pos), volOf(e.pos));
          explosion(_v.set(e.pos.x + A.dir.x * 1.6, 2.2, e.pos.z + A.dir.z * 1.6)); camFx.shake = Math.max(camFx.shake, 0.5); hooks.callout('bossStunned');
        } else if (A.t > 1.6) { A.state = 'recover'; A.t = 0; e.vel.set(0, 0, 0); }
        break;
      }
      case 'stunned': turn = 0; if (A.t > 2.2) { A.state = 'recover'; A.t = 0; } break;
      case 'cannonWind': {
        if (A.t >= 0.7) { A.state = 'salvo'; A.t = 0; A.salvo = p2 ? 7 : 5; A.salvoT = 0; }
        break;
      }
      case 'salvo': {
        A.salvoT -= dt;
        if (A.salvoT <= 0 && A.salvo > 0) {
          A.salvoT = 0.12; const i = (p2 ? 7 : 5) - A.salvo; A.salvo--;
          e.g.updateMatrixWorld(true); const mz = e.parts.armR.localToWorld(_mz.copy(MUZ).sub(e.pivots.armR));
          const spread = (i - ((p2 ? 7 : 5) - 1) / 2) * 0.12;
          _v.set(tp.x, tp.y + 1.1, tp.z).sub(mz); const L = _v.length();
          const ang = Math.atan2(_v.x, _v.z) + spread;
          const aim = _v2.set(mz.x + Math.sin(ang) * L, tp.y + 1.1, mz.z + Math.cos(ang) * L);
          fireOrb(mz, aim, 24, 12, 0.4); e.springs.kick.v += 10;
          Sfx.play('eshot', panOf(e.pos), volOf(e.pos));
        }
        if (A.salvo <= 0 && A.salvoT <= 0) { A.state = 'recover'; A.t = 0; }
        break;
      }
      case 'recover': if (A.t > (p2 ? 0.5 : 0.8)) { A.state = 'walk'; A.t = 0; A.atkT = (p2 ? 1.0 : 1.6) + rand() * 1.0; } break;
    }
    // 转向与移动（冲锋时由冲锋自己处理位移）
    if (turn > 0) e.yaw += clamp(wrapAngle(aimYaw - e.yaw), -turn * dt, turn * dt);
    if (A.state !== 'charge') {
      e.vel.x = damp(e.vel.x, desired.x, 4, dt); e.vel.z = damp(e.vel.z, desired.z, 4, dt); e.vel.y = 0;
      const st = { onGround: true, landV: 0 }; e.pos.y = 0; moveBody(e.pos, e.vel, dt, 1.25, 4.2, st); e.pos.y = floorAt(e.pos.x, e.pos.z, 1);
    }
    // ---- 动画 ----
    const P = e.parts, v = Math.hypot(e.vel.x, e.vel.z);
    A.phase += dt * (1.2 + v * 1.1);
    const walkK = clamp(v / 2.5, 0, 1);
    let legA = Math.sin(A.phase) * 0.42 * walkK, hipY = Math.abs(Math.cos(A.phase)) * 0.08 * walkK, crouch = 0, lean = 0;
    if (A.state === 'stompWind') { const k = smooth(A.t / 0.8); P.legR.rotation.x = -0.8 * k; legA = 0; hipY = 0.25 * k; }
    if (A.state === 'stomp' && A.t < 0.2) { crouch = 0.25 * (1 - A.t / 0.2); }
    if (A.state === 'chargeWind') { crouch = 0.3 * smooth(A.t / 0.5); lean = 0.25 * smooth(A.t / 0.5); }
    if (A.state === 'charge') { lean = 0.35; legA = Math.sin(A.t * 22) * 0.6; }
    if (A.state === 'stunned') { lean = -0.25 + Math.sin(A.t * 9) * 0.05; crouch = 0.35; }
    if (A.state === 'roar') { lean = -0.3 * Math.sin(Math.min(1, A.t / 0.6) * Math.PI); }
    if (A.state !== 'stompWind') { P.legL.rotation.x = legA; P.legR.rotation.x = -legA; }
    const S = e.springs;
    S.kick.v += (-300 * S.kick.x - 22 * S.kick.v) * dt; S.kick.x += S.kick.v * dt;
    S.flX.v += (-150 * S.flX.x - 12 * S.flX.v) * dt; S.flX.x += S.flX.v * dt;
    const rel = clamp(wrapAngle(aimYaw - e.yaw), -0.7, 0.7);
    P.torso.rotation.set(lean + S.flX.x * 0.4, A.state === 'charge' || A.state === 'chargeWind' ? 0 : rel * 0.7, Math.sin(A.phase) * 0.04 * walkK);
    P.head.rotation.set(0, A.state === 'walk' ? rel * 0.3 : 0, 0);
    const aimPitch = -Math.atan2(tp.y + 1.1 - (e.pos.y + 2.35), Math.max(2, dist));
    P.armR.rotation.set((A.state === 'cannonWind' || A.state === 'salvo' ? aimPitch - 0.1 : 0.35) - S.kick.x * 0.5, 0, 0);
    P.armL.rotation.set(A.state === 'charge' || A.state === 'chargeWind' ? -0.35 : 0.1, 0, 0);
    e.g.position.set(e.pos.x, e.pos.y + hipY - crouch, e.pos.z);
    e.g.rotation.set(0, e.yaw, 0);
    // 发光：蓄力/眩晕时散热口与面罩变亮；第二阶段整体更亮
    const tele = A.state === 'stompWind' || A.state === 'chargeWind' || A.state === 'cannonWind';
    e.mats.visor.emissiveIntensity = tele ? 14 : (p2 ? 7 : 4);
    e.mats.core.emissiveIntensity = (A.state === 'stunned' ? 12 : p2 ? 7 : 4) + Math.sin(now * 0.01) * 1.5 + e.flash * 6;
    e.mats.glow.emissiveIntensity = (A.state === 'cannonWind' ? 3 + A.t * 14 : 3) + e.flash * 6;
    const mzk = A.state === 'cannonWind' ? Math.min(1, A.t / 0.7) : A.state === 'salvo' ? 1 : 0;
    T.muz.visible = mzk > 0;
    if (mzk > 0) { T.muz.scale.setScalar(0.5 + mzk * 1.1); (T.muz.material as THREE.MeshBasicMaterial).opacity = 0.2 + 0.6 * mzk; }
    if (p2 && rand() < dt * 18) {   // 排热管在背后：偏移随朝向旋转（原来固定世界 -Z，Boss 朝北时烟从胸前冒出）
      const lx = rand() < 0.5 ? -0.45 : 0.45, cy = Math.cos(e.yaw), sy = Math.sin(e.yaw);
      emit(_v.set(e.pos.x + lx * cy - 0.55 * sy, e.pos.y + 4.1, e.pos.z - lx * sy - 0.55 * cy), _v2.set((rand() - .5) * .4, 2 + rand(), (rand() - .5) * .4), 0.8, 0.3, 0.9, [0.6, 0.55, 0.5], -0.6, 1);
    }
  },
  onHit(e, dmg) { if (dmg > 60) e.springs.flX.v -= 2; },
  onKill(e) {
    const T = vis(e); T.ring.visible = T.wave.visible = T.line.visible = T.muz.visible = false;
    for (let k = 0; k < 4; k++) setTimeout(() => explosion(new V3(e.pos.x + (rand() - .5) * 3, 1 + rand() * 3, e.pos.z + (rand() - .5) * 3)), k * 180);
    camFx.shake = Math.max(camFx.shake, 0.9); hooks.callout('bossDown');
  },
};
