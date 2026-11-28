// 英雄技能的场景物件：能量屏障（铁砧）、穹顶（铁砧终极）、治疗信标（渡鸦）、EMP 手雷（火花）、钩索绳
// 只负责外观与物理（原来在 allies/mates.ts 里的屏障与信标搬到这里）；什么时候放、谁放由 abilities.ts（本机玩家）与 mates.ts（AI）决定
import * as THREE from 'three';
import { V3, clamp, rand, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { Sfx } from '../core/audio';
import { player, barriers, domes, shieldHit, hooks, type Barrier, type Dome } from '../game/state';
import { panOf, volOf } from '../game/player';
import { bodies, type Actor } from '../game/actors';
import { floorAt, rayWorld } from '../world/physics';
import { barrierFx } from '../enemies/common';
import { raycastEnemies, type RayHit } from '../enemies/manager';
import { emit, burst } from '../fx/effects';

const _v = new V3(), _v2 = new V3(), _d = new V3();

// ---------- 六边形网格贴图（屏障与穹顶共用）----------
let _hex: THREE.CanvasTexture | null = null;
function hexTex() {
  if (_hex) return _hex;
  const s = 128, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 2;
  const R = 12, hx = R * Math.sqrt(3);
  for (let row = -1; row < 8; row++) for (let col = -1; col < 6; col++) {
    const cx = col * hx + (row % 2 ? hx / 2 : 0), cy = row * R * 1.5;
    g.beginPath(); for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + k * Math.PI / 3; g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); } g.closePath(); g.stroke();
  }
  const gr = g.createLinearGradient(0, 0, 0, s); gr.addColorStop(0, 'rgba(255,255,255,0.25)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.08)'); gr.addColorStop(1, 'rgba(255,255,255,0.3)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
  _hex = new THREE.CanvasTexture(c); _hex.wrapS = _hex.wrapT = THREE.RepeatWrapping; _hex.repeat.set(2, 1.4); return _hex;
}

// ---------- 能量屏障（铁砧）：竖直 3.4 × 2.3 m ----------
// 两种用法：AI 铁砧 deployBarrier() 放一面 7 秒的屏障；玩家铁砧按住 F 时每帧 holdBarrier() 把屏障放在身前
interface BarrierVis { b: Barrier; mesh: THREE.Mesh; frame: THREE.LineSegments; t: number; dur: number; flash: number; held: boolean; owner: 'player' | 'ai' | null }
let barrierVis: BarrierVis | null = null;
function makeBarrier(): BarrierVis {
  const mat = new THREE.MeshBasicMaterial({ map: hexTex(), color: new THREE.Color(0.5, 2.2, 3.2), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.3), mat); mesh.renderOrder = 4; mesh.visible = false; scene.add(mesh);
  const line = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(3.4, 2.3)), new THREE.LineBasicMaterial({ color: new THREE.Color(0.8, 3.2, 4.5), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  mesh.add(line);
  const b: Barrier = { c: new V3(), n: new V3(0, 0, 1), r: new V3(1, 0, 0), hw: 1.7, hh: 1.15, on: false };
  barriers.push(b);
  return { b, mesh, frame: line, t: 0, dur: 7, flash: 0, held: false, owner: null };
}
function placeBarrier(B: BarrierVis, at: Vec3, facing: Vec3, y: number | null) {
  const n = _d.copy(facing).setY(0).normalize();
  B.b.n.copy(n); B.b.r.set(n.z, 0, -n.x); B.b.c.set(at.x, (y ?? floorAt(at.x, at.z)) + B.b.hh + 0.05, at.z);
  B.mesh.position.copy(B.b.c); B.mesh.lookAt(_v.copy(B.b.c).add(n));
}
/** AI 铁砧：在 at 处朝 facing 展开 dur 秒的屏障 */
export function deployBarrier(at: Vec3, facing: Vec3, dur = 7) {
  const B = barrierVis ||= makeBarrier();
  placeBarrier(B, at, facing, null);
  B.b.on = true; B.t = 0; B.dur = dur; B.held = false; B.owner = 'ai'; B.mesh.visible = true;
  burst(B.b.c, 30, [0.8, 3.5, 4.5], 4, 0.15, 0.5);
  Sfx.play('shieldHit', panOf(at), volOf(at));
}
/** 玩家铁砧举盾：每帧调用，屏障跟着人走（y = 脚下高度，平台上也能用） */
export function holdBarrier(at: Vec3, facing: Vec3, y: number) {
  const B = barrierVis ||= makeBarrier();
  if (!B.b.on || !B.held) { B.t = 0; burst(_v2.set(at.x, y + 1.2, at.z), 24, [0.8, 3.5, 4.5], 3, 0.12, 0.4); Sfx.play('shieldHit', 0, 0.6); }
  placeBarrier(B, at, facing, y);
  B.b.on = true; B.held = true; B.owner = 'player'; B.dur = 1e9; B.mesh.visible = true;
}
export function dropBarrier(owner?: 'player' | 'ai') {
  const B = barrierVis; if (!B || !B.b.on || (owner && B.owner !== owner)) return;
  B.b.on = false; B.held = false; B.mesh.visible = false; B.owner = null;
}
export const barrierActive = (owner?: 'player' | 'ai') => !!barrierVis && barrierVis.b.on && (!owner || barrierVis.owner === owner);
export const barrierRef = () => barrierVis?.b ?? null;
/** 举盾时屏障被击中：由 abilities.ts 设置（扣能量） */
export const gearHooks = {
  barrierDamaged: (_dmg: number) => {},
  /** 联网服务器：扔出 EMP 手雷 / 放了复苏 —— 广播给客户端播画面 */
  onThrow: null as null | ((from: Vec3, vel: Vec3, fuse: number) => void),
  onResurrect: null as null | ((at: Vec3, r: number) => void),
  /** 治疗信标给 AI 队友回血：由 mates.ts 设置 */
  healAllies: (_at: Vec3, _r: number, _amount: number) => {},
};
function updateBarrier(dt: number) {
  const B = barrierVis; if (!B || !B.b.on) return;
  B.t += dt; B.flash = Math.max(0, B.flash - dt * 6);
  const fade = Math.min(1, B.t / 0.2) * (B.held ? 1 : Math.min(1, (B.dur - B.t) / 0.4));
  const warn = !B.held && B.dur - B.t < 1.5 ? 0.7 + 0.3 * Math.sin(B.t * 28) : 1;   // 最后 1.5 秒闪烁：提示屏障即将消失
  (B.mesh.material as THREE.MeshBasicMaterial).opacity = (B.held ? 0.22 : 0.32) * fade * warn + B.flash * 0.35;   // 举盾时更透明，挡在自己眼前不糊屏
  (B.frame.material as THREE.LineBasicMaterial).opacity = 0.9 * fade;
  (B.mesh.material as THREE.MeshBasicMaterial).map!.offset.y = B.t * 0.15;
  if (B.t >= B.dur) dropBarrier();
}

// ---------- 穹顶（铁砧终极）----------
interface DomeVis { d: Dome; mesh: THREE.Mesh; ring: THREE.Mesh; t: number; dur: number; flash: number }
let domeVis: DomeVis | null = null;
function makeDome(): DomeVis {
  const tex = hexTex().clone(); tex.needsUpdate = true; tex.repeat.set(10, 5);
  const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(0.45, 1.9, 2.8), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 20), mat); mesh.renderOrder = 4; mesh.visible = false; scene.add(mesh);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.96, 1, 64), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.8, 3.2, 4.5), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.visible = false; scene.add(ring);
  const d: Dome = { c: new V3(), r: 7, on: false }; domes.push(d);
  return { d, mesh, ring, t: 0, dur: 8, flash: 0 };
}
export function castDome(at: Vec3, r: number, dur: number) {
  const D = domeVis ||= makeDome();
  D.d.c.copy(at); D.d.r = r; D.d.on = true; D.t = 0; D.dur = dur; D.flash = 1;
  D.mesh.position.copy(at); D.mesh.scale.setScalar(0.01); D.mesh.visible = true;
  D.ring.position.set(at.x, at.y + 0.05, at.z); D.ring.scale.setScalar(r); D.ring.visible = true;
  burst(_v.copy(at).setY(at.y + 1), 60, [0.8, 3.5, 4.5], 9, 0.3, 0.7, 3);
  Sfx.play('turretDrop', panOf(at), volOf(at)); Sfx.play('shieldHit', panOf(at), volOf(at));
}
export const domeActive = () => !!domeVis && domeVis.d.on;
export const domeLeft = () => domeVis && domeVis.d.on ? Math.max(0, domeVis.dur - domeVis.t) : 0;
function updateDome(dt: number) {
  const D = domeVis; if (!D || !D.d.on) return;
  D.t += dt; D.flash = Math.max(0, D.flash - dt * 4);
  const grow = Math.min(1, D.t / 0.35), fade = Math.min(1, (D.dur - D.t) / 0.5);
  D.mesh.scale.setScalar(D.d.r * (0.2 + 0.8 * grow * (2 - grow)));
  const warn = D.dur - D.t < 1.5 ? 0.6 + 0.4 * Math.sin(D.t * 26) : 1;
  (D.mesh.material as THREE.MeshBasicMaterial).opacity = (0.16 + D.flash * 0.4) * fade * warn;
  (D.mesh.material as THREE.MeshBasicMaterial).map!.offset.x = D.t * 0.02;
  (D.ring.material as THREE.MeshBasicMaterial).opacity = 0.8 * fade;
  if (D.t >= D.dur) clearDome();
}
export function clearDome() { if (!domeVis) return; domeVis.d.on = false; domeVis.mesh.visible = false; domeVis.ring.visible = false; }

// 屏障 / 穹顶被击中：涟漪；玩家举盾时扣能量
barrierFx.hit = (_p: Vec3, dmg: number) => {
  if (shieldHit.dome >= 0) { if (domeVis) domeVis.flash = Math.min(1, domeVis.flash + 0.5); return; }
  if (!barrierVis) return;
  barrierVis.flash = 1;
  if (barrierVis.held) gearHooks.barrierDamaged(dmg);
};

// ---------- 治疗信标（渡鸦）----------
interface Beacon { g: THREE.Group; pos: Vec3; t: number; dur: number; on: boolean; ring: THREE.Mesh; beam: THREE.Mesh; heal: number }
let beacon: Beacon | null = null;
function makeBeacon(): Beacon {
  const g = new THREE.Group(); g.visible = false; scene.add(g);
  const gm = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 4.5, 1.6), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const rm = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 2.2, 0.5), transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide });   // 普通混合：浅色地面上仍是绿色（加法会洗成白色）
  const ring = new THREE.Mesh(new THREE.RingGeometry(3.9, 4.2, 48), rm); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05; g.add(ring);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.35, 3, 12, 1, true), gm.clone()); beam.position.y = 1.5; g.add(beam);
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), new THREE.MeshStandardMaterial({ color: 0x103010, emissive: 0x9dff6a, emissiveIntensity: 3 })); core.position.y = 0.4; g.add(core);
  return { g, pos: new V3(), t: 0, dur: 6, on: false, ring, beam, heal: 32 };
}
/** 放下治疗信标；y 不传时贴地面（AI 用），玩家放在脚下高度 */
export function dropBeacon(at: Vec3, dur = 6, heal = 32, y: number | null = null) {
  const B = beacon ||= makeBeacon();
  B.pos.set(at.x, y ?? floorAt(at.x, at.z), at.z); B.g.position.copy(B.pos); B.t = 0; B.dur = dur; B.heal = heal; B.on = true; B.g.visible = true;
  Sfx.play('heal', panOf(at), volOf(at) * 0.8);
}
export const beaconActive = () => !!beacon && beacon.on;
function updateBeacon(dt: number) {
  const B = beacon; if (!B || !B.on) return;
  B.t += dt; const k = 1 - B.t / B.dur;
  (B.ring.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.35 * Math.sin(B.t * 6) * 0.5 + 0.2 * k;
  B.beam.scale.set(1, 0.6 + k * 0.4, 1); B.g.children[2].rotation.y += dt * 2;
  // 信标落在玩家脚下：镜头处在加法光柱内/旁边时整屏被绿光糊满 → 离中心 1m 内完全隐藏，4m 处恢复
  const bd = Math.hypot(player.pos.x - B.pos.x, player.pos.z - B.pos.z);
  (B.beam.material as THREE.MeshBasicMaterial).opacity = 0.8 * clamp((bd - 1) / 3, 0, 1);
  if (rand() < dt * 20) emit(_v.set(B.pos.x + (rand() - .5) * 6, B.pos.y + 0.2, B.pos.z + (rand() - .5) * 6), _v2.set(0, 1.2 + rand(), 0), 0.9, 0.1, 0, [1, 4, 1.2], 0, 1);
  // 圈里的真人（本机 / 远端）回血；AI 队友由 mates.ts 处理
  for (const a of bodies()) if (!a.downed && a.hp > 0 && a.hp < a.maxHp && Math.hypot(a.pos.x - B.pos.x, a.pos.z - B.pos.z) < 4.2 && Math.abs(a.pos.y - B.pos.y) < 2.5) { a.hp = Math.min(a.maxHp, a.hp + B.heal * dt); if (a === (player as unknown)) hooks.refreshHud(); }
  gearHooks.healAllies(B.pos, 4.2, B.heal * dt);
  if (B.t >= B.dur) { B.on = false; B.g.visible = false; }
}

// ---------- EMP 手雷（火花）：抛物线飞行，碰到敌人或引信到时引爆 ----------
interface Grenade { m: THREE.Mesh; v: Vec3; t: number; fuse: number; live: boolean; onBlast: (p: Vec3) => void }
const nadeGeo = new THREE.IcosahedronGeometry(0.075, 1), nadeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 4.5, 6) });
const nades: Grenade[] = [];
const blastRings: { m: THREE.Mesh; t: number; r: number }[] = [];
const hitsTmp: RayHit[] = [];
export function throwGrenade(from: Vec3, vel: Vec3, fuse: number, onBlast: (p: Vec3) => void) {
  let g = nades.find(n => !n.live);
  if (!g) { g = { m: new THREE.Mesh(nadeGeo, nadeMat), v: new V3(), t: 0, fuse, live: false, onBlast }; scene.add(g.m); nades.push(g); }
  g.m.position.copy(from); g.v.copy(vel); g.t = 0; g.fuse = fuse; g.live = true; g.onBlast = onBlast; g.m.visible = true;
  Sfx.play('swap', panOf(from), volOf(from) * 0.7);
  gearHooks.onThrow?.(from, vel, fuse);
}
/** EMP 爆开的视觉：青色冲击环 + 电火花 */
export function empBurst(p: Vec3, r: number) {
  let ring = blastRings.find(x => x.t >= 0.5);
  if (!ring) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.8, 3, 4.5), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    m.renderOrder = 4; scene.add(m); ring = { m, t: 0.5, r }; blastRings.push(ring);
  }
  ring.t = 0; ring.r = r; ring.m.position.copy(p); ring.m.visible = true;
  burst(p, 70, [1.5, 4.5, 6], 8, 0.2, 0.6, 2);
  Sfx.play('zap', panOf(p), volOf(p)); Sfx.play('shieldBreak', panOf(p), volOf(p) * 0.6);
}
function updateGrenades(dt: number) {
  for (const g of nades) {
    if (!g.live) continue;
    g.t += dt; g.v.y -= 18 * dt;
    const p = g.m.position; _v.copy(p);
    const seg = g.v.length() * dt; _d.copy(g.v).normalize();
    // 碰到敌人：立刻引爆
    raycastEnemies(_v, _d, seg + 0.1, hitsTmp);
    if (hitsTmp.length) { p.addScaledVector(_d, hitsTmp[0].t); explode(g); continue; }
    const r = rayWorld(_v, _d, seg);
    if (r.n && r.t < seg) {   // 撞墙 / 落地：反弹并减速
      p.addScaledVector(_d, Math.max(0, r.t - 0.02));
      const n = r.n, vn = g.v.dot(n); g.v.addScaledVector(n, -1.6 * vn).multiplyScalar(0.45);
    } else p.addScaledVector(g.v, dt);
    if (rand() < 0.7) emit(p, _v2.set((rand() - .5) * .4, (rand() - .5) * .4, (rand() - .5) * .4), 0.18, 0.06, 0, [1.5, 4.5, 6]);
    if (g.t >= g.fuse) explode(g);
  }
  for (const b of blastRings) {
    if (b.t >= 0.5) continue;
    b.t += dt; const k = Math.min(1, b.t / 0.5);
    b.m.scale.setScalar(b.r * (0.2 + 0.8 * Math.sqrt(k))); (b.m.material as THREE.MeshBasicMaterial).opacity = 0.45 * (1 - k);
    if (b.t >= 0.5) b.m.visible = false;
  }
}
function explode(g: Grenade) { g.live = false; g.m.visible = false; const p = g.m.position.clone(); g.onBlast(p); }

// ---------- 钩索绳（渡鸦）：从手到锚点的一根光线 ----------
let rope: THREE.Line | null = null;
export function showRope(from: Vec3 | null, to?: Vec3) {
  if (!from || !to) { if (rope) rope.visible = false; return; }
  if (!rope) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    rope = new THREE.Line(g, new THREE.LineBasicMaterial({ color: new THREE.Color(1, 4, 3.6), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    rope.frustumCulled = false; scene.add(rope);
  }
  const a = rope.geometry.attributes.position as THREE.BufferAttribute;
  a.setXYZ(0, from.x, from.y, from.z); a.setXYZ(1, to.x, to.y, to.z); a.needsUpdate = true; rope.visible = true;
}

// ---------- 纳米无人机（白鹭）：附着在目标肩头绕圈，临时护甲还在就一直亮着 ----------
interface Nano { g: THREE.Group; target: Actor | null; t: number; dur: number; shell: THREE.Mesh }
let nano: Nano | null = null;
function makeNano(): Nano {
  const g = new THREE.Group(); g.visible = false; scene.add(g);
  const body = new THREE.Mesh(new THREE.OctahedronGeometry(0.07, 0), new THREE.MeshStandardMaterial({ color: 0xeef3f0, emissive: 0x8dffc0, emissiveIntensity: 1.5, metalness: 0.3, roughness: 0.4 }));
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.012, 6, 20), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 4, 2.2) }));
  ring.rotation.x = Math.PI / 2; g.add(body, ring);
  // 目标身上的一层淡绿护壳（只在有临时护甲时显示）
  const shell = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12), new THREE.MeshBasicMaterial({ map: hexTex(), color: new THREE.Color(0.35, 1.8, 0.9), transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  shell.scale.set(0.55, 1.05, 0.55); shell.visible = false; scene.add(shell);
  return { g, target: null, t: 0, dur: 6, shell };
}
export function attachNano(target: Actor, dur: number) {
  const N = nano ||= makeNano();
  N.target = target; N.t = 0; N.dur = dur; N.g.visible = true;
  burst(_v.set(target.pos.x, target.pos.y + 1.4, target.pos.z), 26, [1, 4, 2.2], 3, 0.12, 0.5);
  Sfx.play('nano', panOf(target.pos), volOf(target.pos));
}
function updateNano(dt: number) {
  const N = nano; if (!N || !N.target) return;
  N.t += dt;
  const a = N.target, left = (a.tempArmor ?? 0) > 0 && N.t < N.dur;
  if (!left || !a.active || a.spectating) { N.target = null; N.g.visible = false; N.shell.visible = false; return; }
  const ang = N.t * 3.2;
  N.g.position.set(a.pos.x + Math.cos(ang) * 0.5, a.pos.y + (a.downed ? 0.9 : 1.75) + Math.sin(N.t * 5) * 0.05, a.pos.z + Math.sin(ang) * 0.5);
  N.g.rotation.y += dt * 4;
  // 自己身上不画护壳（第一人称会糊屏）
  const me = a === (player as unknown as Actor);
  N.shell.visible = !me; if (!me) { N.shell.position.set(a.pos.x, a.pos.y + (a.downed ? 0.5 : 0.95), a.pos.z); (N.shell.material as THREE.MeshBasicMaterial).opacity = 0.1 + 0.08 * Math.sin(N.t * 6); }
}
// ---------- 复苏（白鹭终极）：从脚下扩散的光环 ----------
let reviveRing: { m: THREE.Mesh; t: number; r: number } | null = null;
export function resurrectFx(at: Vec3, r: number) {
  if (!reviveRing) {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 64), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 4.5, 2.2), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    m.rotation.x = -Math.PI / 2; m.renderOrder = 4; scene.add(m); reviveRing = { m, t: 1, r };
  }
  const R = reviveRing; R.t = 0; R.r = r; R.m.position.set(at.x, at.y + 0.08, at.z); R.m.visible = true;
  burst(_v.set(at.x, at.y + 1, at.z), 90, [1, 4.5, 2.2], 10, 0.3, 0.8, 3);
  Sfx.play('resurrect', panOf(at), volOf(at));
  gearHooks.onResurrect?.(at, r);
}
function updateReviveRing(dt: number) {
  const R = reviveRing; if (!R || R.t >= 1) return;
  R.t += dt / 0.8; const k = Math.min(1, R.t);
  R.m.scale.setScalar(R.r * (0.1 + 0.9 * Math.sqrt(k))); (R.m.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k);
  if (R.t >= 1) R.m.visible = false;
}
/** 推进背包的尾焰（每步调用，at = 背包喷口） */
export function jetFx(at: Vec3, strong: boolean) {
  for (let i = 0; i < (strong ? 3 : 1); i++) emit(_v2.set(at.x + (rand() - .5) * 0.2, at.y, at.z + (rand() - .5) * 0.2), _d.set((rand() - .5) * 0.6, strong ? -5 - rand() * 2 : -2, (rand() - .5) * 0.6), strong ? 0.35 : 0.25, 0.12, 0, [1.2, 4.5, 2.4], 0, 1);
}

// ---------- 每帧更新 / 重置 ----------
export function updateGear(dt: number) { updateBarrier(dt); updateDome(dt); updateBeacon(dt); updateGrenades(dt); updateNano(dt); updateReviveRing(dt); }
export function clearGear() {
  dropBarrier(); clearDome();
  if (beacon) { beacon.on = false; beacon.g.visible = false; }
  for (const g of nades) { g.live = false; g.m.visible = false; }
  for (const b of blastRings) { b.t = 0.5; b.m.visible = false; }
  showRope(null);
  if (nano) { nano.target = null; nano.g.visible = false; nano.shell.visible = false; }
  if (reviveRing) { reviveRing.t = 1; reviveRing.m.visible = false; }
}

// ---------- 联网（M5c）：服务器把物件状态写进快照，客户端照着摆 ----------
const rd = (v: number, k = 100) => Math.round(v * k) / k;
/** 服务器：屏障 / 穹顶 / 信标 / 纳米无人机现在的状态；actorKey 把角色换成联网键 */
export function gearWire(actorKey: (a: Actor) => string) {
  const out: Record<string, unknown> = {};
  const B = barrierVis;
  if (B && B.b.on) out.bar = [rd(B.b.c.x), rd(B.b.c.y), rd(B.b.c.z), rd(B.b.n.x, 1000), rd(B.b.n.z, 1000), B.held ? 1 : 0];
  const D = domeVis;
  if (D && D.d.on) out.dome = [rd(D.d.c.x), rd(D.d.c.y), rd(D.d.c.z), rd(D.d.r), rd(Math.max(0, D.dur - D.t))];
  const E = beacon;
  if (E && E.on) out.bea = [rd(E.pos.x), rd(E.pos.y), rd(E.pos.z), rd(Math.max(0, E.dur - E.t)), E.heal];
  const N = nano;
  if (N && N.target) { const k = actorKey(N.target); if (k) out.nano = [k, rd(Math.max(0, N.dur - N.t))]; }
  return out;
}
/** 客户端：屏障按快照摆（held：举着的屏障，c 已经是服务器算好的位置） */
export function barrierPuppet(w: number[] | undefined) {
  if (!w) { dropBarrier(); return; }
  const B = barrierVis ||= makeBarrier();
  const [cx, cy, cz, nx, nz, held] = w;
  if (!B.b.on) { B.t = 0; burst(_v2.set(cx, cy, cz), 24, [0.8, 3.5, 4.5], 3, 0.12, 0.4); }
  B.b.n.set(nx, 0, nz).normalize(); B.b.r.set(B.b.n.z, 0, -B.b.n.x); B.b.c.set(cx, cy, cz);
  B.mesh.position.copy(B.b.c); B.mesh.lookAt(_v.copy(B.b.c).add(B.b.n));
  B.b.on = true; B.held = !!held; B.owner = held ? 'player' : 'ai'; B.dur = 1e9; B.mesh.visible = true;
}
/** 客户端：举着屏障的远端铁砧 —— 每步按他插值后的位置摆在身前 1.4 米（比快照的 20 次 / 秒平滑） */
export function barrierFollow(pos: Vec3, yaw: number) {
  const B = barrierVis; if (!B || !B.b.on || !B.held) return;
  _v.set(pos.x - Math.sin(yaw) * 1.4, 0, pos.z - Math.cos(yaw) * 1.4);
  placeBarrier(B, _v, _d.set(-Math.sin(yaw), 0, -Math.cos(yaw)), pos.y);
}
export function domePuppet(w: number[] | undefined) {
  if (!w) { if (domeVis?.d.on) clearDome(); return; }
  const [x, y, z, r, left] = w;
  if (!domeVis?.d.on) castDome(_v.set(x, y, z), r, left);
  else if (domeVis) domeVis.dur = domeVis.t + left;
}
export function beaconPuppet(w: number[] | undefined) {
  if (!w) { if (beacon?.on) { beacon.on = false; beacon.g.visible = false; } return; }
  const [x, y, z, left, heal] = w;
  if (!beacon?.on || Math.hypot(beacon.pos.x - x, beacon.pos.z - z) > 0.5) dropBeacon(_v.set(x, y, z), left, heal, y);
  else beacon.dur = beacon.t + left;
}
export function nanoPuppet(target: Actor | null, left: number) {
  if (!target) { if (nano?.target) { nano.target = null; nano.g.visible = false; nano.shell.visible = false; } return; }
  if (nano?.target !== target) attachNano(target, left);
  else if (nano) nano.dur = nano.t + left;
}
