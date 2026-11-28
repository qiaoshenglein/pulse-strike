// 重甲盾兵：正面能量盾（吸收伤害、受击涟漪、可被击碎后再生）+ 背后动力核心弱点（×2.5）
// 行为：举盾推进 → 中距离齐射三发 → 贴近后蓄力重锤（范围伤害 + 击退）
import * as THREE from 'three';
import { V3, rand } from '../core/util';
import { Sfx } from '../core/audio';
import { findPath } from '../world/nav';
import { player, camFx, allyList } from '../game/state';
import { panOf, volOf } from '../game/player';
import { liveActors, nearestHumanPos } from '../game/actors';
import { burst, explosion } from '../fx/effects';
import { model } from '../models/parts';
import { groundMove, turnToward, fireOrb } from './common';
import { animateHumanoid, armMuzzle, followPath, perceive, pickPatrol } from './guard';
import { enemies } from './registry';
import type { Enemy, EnemyType } from './enemy';

const SHIELD_MAX = 400, SHIELD_DOWN = 5, SHIELD_REGEN = 110, SHIELD_DELAY = 3.5;
const _to = new V3(), _mz = new V3(), _lo = new V3(), _ld = new V3(), _p = new V3(), _inv = new THREE.Matrix4(), _v = new V3();

const SHIELD_VS = `varying vec3 vLocal; varying vec3 vN; varying vec3 vView;
void main(){ vLocal = position; vec4 wp = modelMatrix * vec4(position, 1.0); vN = normalize(mat3(modelMatrix) * normal);
  vView = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }`;
const SHIELD_FS = `uniform float uTime, uHp, uDeploy, uR, uHalf, uH, uBreak; uniform vec3 uColor; uniform vec4 uHits[4];
varying vec3 vLocal; varying vec3 vN; varying vec3 vView;
float hexEdge(vec2 p){ p *= 6.0; vec2 r = vec2(1.0, 1.7320508), h = r * 0.5;
  vec2 a = mod(p, r) - h, b = mod(p - h, r) - h; vec2 g = dot(a, a) < dot(b, b) ? a : b; vec2 q = abs(g);
  return 0.5 - max(dot(q, normalize(r)), q.x); }
void main(){
  float ang = atan(vLocal.x, vLocal.z);
  vec2 hp = vec2(ang * uR, vLocal.y);
  if (uBreak > 0.0 && fract(sin(dot(floor(hp * 3.0), vec2(12.9898, 78.233))) * 43758.5453) < uBreak) discard;   // 破碎：逐格溶解
  float e = hexEdge(hp);
  float edge = smoothstep(0.07, 0.0, e);
  float fres = pow(1.0 - abs(dot(normalize(vN), vView)), 2.0);
  float border = 1.0 - min(smoothstep(uHalf, uHalf - 0.07, abs(ang)), smoothstep(uH * 0.5, uH * 0.5 - 0.08, abs(vLocal.y)));
  float scan = 0.5 + 0.5 * sin(vLocal.y * 14.0 - uTime * 3.0);
  float ripple = 0.0;
  for (int i = 0; i < 4; i++) { float age = uTime - uHits[i].w; if (age < 0.0 || age > 0.6) continue;
    float d = distance(vLocal, uHits[i].xyz); float k = 1.0 - age / 0.6;
    ripple += smoothstep(0.12, 0.0, abs(d - age * 2.2)) * k * 1.4 + smoothstep(0.35, 0.0, d) * k; }
  float low = 1.0 - uHp;
  float flicker = low > 0.65 ? 0.75 + 0.25 * sin(uTime * 18.0) : 1.0;   // 低血量柔和脉动（避免高频硬闪）
  float a = (0.05 + edge * 0.22 + fres * 0.3 + border * 0.45 + scan * 0.03 + ripple) * flicker * uDeploy * (1.0 - uBreak);
  vec3 col = mix(uColor, vec3(2.4, 0.35, 0.15), low * 0.7) * (1.0 + ripple * 1.5);
  gl_FragColor = vec4(col * a, 1.0);   // 叠加混合：alpha 只乘一次
}`;

export const SHIELD: EnemyType = {
  id: 'shield', name: '重甲盾兵', model: 'shield', hp: 350,
  colors: { paint: 0x717983, accent: 0xd8382f, dark: 0x2a2e35, metal: 0xa0a8b2 }, glow: 0xff6a2a, visor: 0xff4a2a, outline: 0xc4161c,
  hierarchy: { base: '', torso: '', head: 'torso', armL: 'torso', armR: 'torso' },
  hits: [
    { g: 'head', c: [0, 1.8, 0.01], r: 0.25, head: true },
    { g: 'torso', c: [0, 1.3, -0.03], r: 0.48 }, { g: 'base', c: [0, 0.66, 0], r: 0.32 },
    { g: 'torso', c: [0.6, 1.5, 0], r: 0.25 }, { g: 'torso', c: [-0.6, 1.5, 0], r: 0.25 },
    { g: 'armR', c: [0.74, 1.15, 0.42], r: 0.19 }, { g: 'armL', c: [-0.72, 1.08, 0.22], r: 0.2 },
    { g: 'armL', c: [-0.76, 1.22, 0.5], r: 0.24, crit: 0.5 }, { g: 'armL', c: [-0.76, 0.8, 0.5], r: 0.24, crit: 0.5 },   // 臂盾板：命中只造成一半伤害
    { g: 'torso', c: [0, 1.35, -0.47], r: 0.2, crit: 2.5 },    // 背后动力核心（弱点）
  ],
  build(e) {
    const s = model('shield').shield;
    const geo = new THREE.CylinderGeometry(s.radius, s.radius, s.height, 28, 1, true, -s.halfAngle, s.halfAngle * 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uHp: { value: 1 }, uDeploy: { value: 1 }, uBreak: { value: 0 }, uR: { value: s.radius }, uHalf: { value: s.halfAngle }, uH: { value: s.height },
        uColor: { value: new THREE.Color(2.2, 0.95, 0.32) }, uHits: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, -10)) } },
      vertexShader: SHIELD_VS, fragmentShader: SHIELD_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat); mesh.renderOrder = 3;
    // 挂在躯干上：随躯干转向目标，受击晃动也会带动护盾
    mesh.position.set(s.center[0], s.center[1], s.center[2]).sub(e.pivots.torso);
    e.parts.torso.add(mesh);
    e.ai = {}; (e as any).shieldMesh = mesh; (e as any).shieldMat = mat; (e as any).shieldSpec = s;
  },
  spawn(e) {
    Object.assign(e.ai, { state: 'patrol', path: [], repath: 0, see: false, lostT: 0, lastKnown: new V3(), tgt: null, react: 0, think: rand() * 0.2,
      volleyCd: 2 + rand(), tele: 0, slamCd: 1.5, slamT: -1, chaseT: 0,
      sh: { hp: SHIELD_MAX, down: 0, lastHit: -1e9, hitIdx: 0, deploy: 1, sfxT: 0, breakT: 0 } });
    e.yaw = rand() * 6.28; pickPatrol(e);
    (e as any).shieldMesh.visible = true; (e as any).shieldMesh.scale.setScalar(1); (e as any).shieldMat.uniforms.uBreak.value = 0;
  },
  update(e, dt) {
    const A = e.ai, sh = A.sh, now = performance.now() / 1000;
    perceive(e, dt, 30);
    const tp = A.see && A.tgt ? A.tgt.ground : A.lastKnown;
    const toP = _to.set(tp.x - e.pos.x, 0, tp.z - e.pos.z), dist = toP.length();
    const desired = new V3(); let speed = 0, faceYaw = e.yaw;
    if (A.state === 'patrol') { speed = 1.5; if (!A.path.length) pickPatrol(e); faceYaw = followPath(e, desired); }
    else {
      // 举盾推进：保持正面朝向目标，沿路径逼近
      A.repath -= dt; if (A.repath <= 0) { A.repath = 1.0; A.path = findPath(e.pos, A.lastKnown); }
      if (A.slamT < 0 && dist > 2.6) { followPath(e, desired); speed = 2.3; }
      faceYaw = Math.atan2(toP.x, toP.z);
      if (!A.see) { A.lostT += dt; if (A.lostT > 6) { A.state = 'patrol'; pickPatrol(e); } }
      A.react -= dt;
      // 近身重锤：0.7s 蓄力 → 正面扇区 4m 内造成伤害与击退
      A.slamCd -= dt;
      if (A.slamT >= 0) {
        A.slamT += dt;
        if (A.slamT >= 0.7) {
          A.slamT = -1; A.slamCd = 3;
          const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
          burst(new V3(e.pos.x + fx * 1.4, 0.2, e.pos.z + fz * 1.4), 40, [5, 2, 0.6], 9, 0.4, 0.5, 6);
          Sfx.play('slam', panOf(e.pos), volOf(e.pos));
          const pd = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
          // 正面扇区 4m 内的角色（真人 / 队友）：伤害 + 击退
          for (const a of liveActors()) {
            const ad = Math.hypot(a.pos.x - e.pos.x, a.pos.z - e.pos.z);
            if (ad >= 4 || ((a.pos.x - e.pos.x) * fx + (a.pos.z - e.pos.z) * fz) / Math.max(ad, 0.01) <= 0.2) continue;
            a.hurt(30, e.pos); a.knock(_v.set(a.pos.x - e.pos.x, 0, a.pos.z - e.pos.z).normalize(), 9, 5);
          }
          if (pd < 9) camFx.shake = Math.max(camFx.shake, 0.6 - pd * 0.05);
          for (const t of allyList()) if (Math.hypot(t.pos.x - e.pos.x, t.pos.z - e.pos.z) < 4) t.hurt(t.kind === 'turret' ? 60 : 30, e.pos);
        }
      } else if (A.react <= 0 && A.see && dist < 3.4 && A.slamCd <= 0) { A.slamT = 0; Sfx.play('slamCharge', panOf(e.pos), volOf(e.pos)); }
      // 中距离齐射：0.5s 蓄力后扇形三发
      else if (A.react <= 0 && A.see && dist > 5 && dist < 22) {
        if (A.tele > 0) { A.tele -= dt; if (A.tele <= 0) volley(e); }
        else { A.volleyCd -= dt; if (A.volleyCd <= 0) { A.tele = 0.5; A.volleyCd = 3.2 + rand() * 1.2; Sfx.play('charge', panOf(e.pos), volOf(e.pos)); } }
      }
    }
    groundMove(e, desired, speed, enemies, dt);
    turnToward(e, faceYaw, 5, dt);
    const tele = A.tele > 0 ? 1 - A.tele / 0.5 : 0;
    animateHumanoid(e, dt, A.state !== 'patrol' && A.tgt ? A.tgt.aim : null, tele);
    // 重锤蓄力：右臂高举
    if (A.slamT >= 0) e.parts.armR.rotation.x = -1.6 * Math.min(1, A.slamT / 0.5) + (A.slamT > 0.6 ? 2.2 * (A.slamT - 0.6) / 0.1 : 0);
    // 护盾：破碎后冷却再生
    if (sh.breakT > 0) { sh.breakT -= dt; (e as any).shieldMat.uniforms.uBreak.value = 1 - Math.max(0, sh.breakT) / 0.25; if (sh.breakT <= 0) (e as any).shieldMesh.visible = false; }
    if (sh.down > 0) { sh.down -= dt; if (sh.down <= 0) { sh.hp = SHIELD_MAX * 0.4; sh.deploy = 0; (e as any).shieldMesh.visible = true; (e as any).shieldMat.uniforms.uBreak.value = 0; } }
    else if (now - sh.lastHit > SHIELD_DELAY) sh.hp = Math.min(SHIELD_MAX, sh.hp + SHIELD_REGEN * dt);
    sh.deploy = Math.min(1, sh.deploy + dt * 2.5);
    const mat = (e as any).shieldMat as THREE.ShaderMaterial, mesh = (e as any).shieldMesh as THREE.Mesh;
    mat.uniforms.uTime.value = now; mat.uniforms.uHp.value = sh.hp / SHIELD_MAX; mat.uniforms.uDeploy.value = sh.deploy;
    mesh.scale.set(1, 0.3 + 0.7 * sh.deploy, 1);
    e.mats.visor.emissiveIntensity = A.tele > 0 || A.slamT >= 0 ? 14 : 4;
    e.mats.core.emissiveIntensity = 4 + Math.sin(e.bob * 4) * 1.5 + e.flash * 8;
    e.mats.glow.emissiveIntensity = 3 + e.flash * 6;
  },
  onHit(e) { if (e.ai.state === 'patrol') { e.ai.state = 'attack'; e.ai.lastKnown.copy(nearestHumanPos(e.pos)); } },
  onKill(e) { (e as any).shieldMesh.visible = false; },
  /** 射线与护盾（圆柱面片的外侧）求交：只挡从外部射来的子弹 */
  rayShield(e, o, d, maxT) {
    const sh = e.ai.sh, mesh = (e as any).shieldMesh as THREE.Mesh, s = (e as any).shieldSpec;
    if (!sh || sh.down > 0 || !mesh.visible || sh.deploy < 0.5) return -1;
    mesh.updateWorldMatrix(true, false);
    _inv.copy(mesh.matrixWorld).invert();
    _lo.copy(o).applyMatrix4(_inv); _ld.copy(d).transformDirection(_inv);
    const R = s.radius, a = _ld.x * _ld.x + _ld.z * _ld.z, b = 2 * (_lo.x * _ld.x + _lo.z * _ld.z), c = _lo.x * _lo.x + _lo.z * _lo.z - R * R;
    if (c < 0 || a < 1e-8) return -1;   // 射手在护盾圆内（贴身）时不挡
    const disc = b * b - 4 * a * c; if (disc < 0) return -1;
    const t1 = (-b - Math.sqrt(disc)) / (2 * a); if (t1 < 0) return -1;
    _p.copy(_lo).addScaledVector(_ld, t1);
    if (Math.abs(_p.y) > s.height * 0.5 * mesh.scale.y || Math.abs(Math.atan2(_p.x, _p.z)) > s.halfAngle) return -1;
    const pw = mesh.localToWorld(_p.clone()), tw = o.distanceTo(pw);
    return tw <= maxT ? tw : -1;
  },
  damageShield(e, dmg, pw) {
    const sh = e.ai.sh, mesh = (e as any).shieldMesh as THREE.Mesh, mat = (e as any).shieldMat as THREE.ShaderMaterial;
    const now = performance.now() / 1000;
    sh.hp -= dmg; sh.lastHit = now;
    const lp = mesh.worldToLocal(pw.clone());
    mat.uniforms.uHits.value[sh.hitIdx].set(lp.x, lp.y, lp.z, now); sh.hitIdx = (sh.hitIdx + 1) % 4;
    if (now - sh.sfxT > 0.06) { sh.sfxT = now; Sfx.play('shieldHit', panOf(e.pos), volOf(e.pos)); }
    if (sh.hp <= 0) {
      sh.hp = 0; sh.down = SHIELD_DOWN; sh.breakT = 0.25;   // 0.25 秒溶解后隐藏
      mesh.getWorldPosition(_v); burst(_v, 70, [5, 2.2, 0.7], 6, 0.12, 0.9, 4);
      explosion(mesh.localToWorld(new V3(0, 0, s0(e))));
      Sfx.play('shieldBreak', panOf(e.pos), volOf(e.pos));
    }
  },
};
const s0 = (e: Enemy) => (e as any).shieldSpec.radius;

function volley(e: Enemy) {
  const t = e.ai.tgt; if (!t) return;
  const mz = armMuzzle(e, _mz);
  for (const off of [-1, 0, 1]) {
    const aim = t.aim.clone();
    _v.set(aim.x - mz.x, 0, aim.z - mz.z); const d = _v.length();
    aim.x += -_v.z / d * off * d * 0.07; aim.z += _v.x / d * off * d * 0.07;
    fireOrb(mz, aim, 22, 8, 0.3);
  }
  e.springs.kick.v += 12; Sfx.play('eshot', panOf(e.pos), volOf(e.pos));
}
