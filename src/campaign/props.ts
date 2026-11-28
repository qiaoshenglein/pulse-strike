// 任务道具：终端 / 干扰器 / 控制台、守点区域圈、目标光柱（都挂在 levelRoot 下，换地图时一起卸载）
import * as THREE from 'three';
import { V3, type Vec3 } from '../core/util';
import { levelRoot } from '../world/level';
import { floorAt } from '../world/physics';
import type { PropKind } from './chapters';

const M = {
  body: new THREE.MeshStandardMaterial({ color: 0x2e3540, metalness: 0.6, roughness: 0.4 }),
  white: new THREE.MeshStandardMaterial({ color: 0xe8edf2, metalness: 0.1, roughness: 0.45 }),
  orange: new THREE.MeshStandardMaterial({ color: 0xf06a1c, roughness: 0.5 }),
};
const glow = (hex: number, i = 3) => new THREE.MeshStandardMaterial({ color: 0x050a0c, emissive: hex, emissiveIntensity: i });

export interface Prop { g: THREE.Group; kind: PropKind; pos: Vec3; screen: THREE.MeshStandardMaterial; spin?: THREE.Object3D; state: 'idle' | 'active' | 'done' }
export function makeProp(kind: PropKind, x: number, z: number, yaw = 0): Prop {
  const g = new THREE.Group(), y = floorAt(x, z); g.position.set(x, y, z); g.rotation.y = yaw; levelRoot.add(g);
  const screen = glow(0x58f3ff, 2.5);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, px: number, py: number, pz: number, rx = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, py, pz); m.rotation.x = rx; m.castShadow = true; g.add(m); return m; };
  let spin: THREE.Object3D | undefined;
  if (kind === 'terminal') {
    add(new THREE.BoxGeometry(0.9, 1.1, 0.5), M.body, 0, 0.55, 0);
    add(new THREE.BoxGeometry(0.95, 0.12, 0.55), M.orange, 0, 1.12, 0);
    add(new THREE.BoxGeometry(0.8, 0.55, 0.06), M.body, 0, 1.45, 0.05, -0.35);
    add(new THREE.PlaneGeometry(0.7, 0.45), screen, 0, 1.46, 0.095, -0.35);
    add(new THREE.CylinderGeometry(0.02, 0.02, 0.8, 6), M.white, 0.35, 1.5, -0.15);
    spin = add(new THREE.SphereGeometry(0.05, 8, 6), glow(0xff9c1a, 4), 0.35, 1.92, -0.15);
  } else if (kind === 'jammer') {
    for (let k = 0; k < 3; k++) { const a = k / 3 * Math.PI * 2; const leg = add(new THREE.CylinderGeometry(0.04, 0.05, 1.5, 6), M.body, Math.cos(a) * 0.35, 0.7, Math.sin(a) * 0.35); leg.rotation.set(Math.sin(a) * 0.3, 0, -Math.cos(a) * 0.3); }
    add(new THREE.BoxGeometry(0.5, 0.4, 0.5), M.white, 0, 1.45, 0);
    add(new THREE.BoxGeometry(0.52, 0.07, 0.52), screen, 0, 1.45, 0);   // 发光腰带：远处也能认出是敌方红色设备；拆除后随 screen 变绿
    const dish = new THREE.Group(); dish.position.set(0, 1.85, 0); g.add(dish);
    const d = new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 6, 0, Math.PI * 2, 0, Math.PI * 0.35), M.white); d.rotation.x = -Math.PI / 2 + 0.3; dish.add(d);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), screen); tip.position.set(0, 0.15, 0.35); dish.add(tip);
    spin = dish; screen.emissive.setHex(0xff4a3d);
  } else {
    add(new THREE.BoxGeometry(1.8, 1.0, 0.8), M.body, 0, 0.5, 0);
    add(new THREE.BoxGeometry(1.85, 0.1, 0.85), M.orange, 0, 1.02, 0);
    add(new THREE.BoxGeometry(1.6, 0.7, 0.08), M.body, 0, 1.45, -0.2, -0.25);
    add(new THREE.PlaneGeometry(1.45, 0.55), screen, 0, 1.46, -0.15, -0.25);
    for (const sx of [-0.6, 0, 0.6]) add(new THREE.BoxGeometry(0.3, 0.04, 0.2), glow(0xff9c1a, 2), sx, 1.08, 0.2);
  }
  return { g, kind, pos: new V3(x, y, z), screen, spin, state: 'idle' };
}
export function setPropState(p: Prop, s: Prop['state']) {
  p.state = s;
  p.screen.emissive.setHex(s === 'done' ? 0x9dff6a : p.kind === 'jammer' ? 0xff4a3d : s === 'active' ? 0xff9c1a : 0x58f3ff);
  p.screen.emissiveIntensity = s === 'done' ? 3 : 2.5;
}
export function animateProps(props: Prop[], dt: number, now: number) {
  for (const p of props) {
    if (p.spin && p.state !== 'done') p.spin.rotation.y += dt * (p.kind === 'jammer' ? 2.2 : 0);
    if (p.state === 'active') p.screen.emissiveIntensity = 2.5 + Math.sin(now * 0.012) * 1.5;
    if (p.kind === 'jammer' && p.state === 'done' && p.spin) p.spin.rotation.x = Math.min(1.2, p.spin.rotation.x + dt * 2);
  }
}

// ---------- 守点区域圈 + 目标光柱 ----------
const zoneMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.6, 3.4), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
const wallMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.6, 2.2), transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
const pillarMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 2.4, 3.2), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
export interface Zone { g: THREE.Group; r: number; ring: THREE.Mesh; wall: THREE.Mesh }
let zone: Zone | null = null, pillar: THREE.Mesh | null = null;
/** 联网服务器：守点圈 / 目标光柱现在在哪（快照用）；inside = 圈里有人 */
export const propsView = { zone: null as number[] | null, pillar: null as number[] | null, inside: false };
const rd = (v: number) => Math.round(v * 100) / 100;
export function showZone(at: Vec3 | null, r = 6) {
  if (!zone || zone.g.parent !== levelRoot) {
    const g = new THREE.Group(); levelRoot.add(g);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 72), zoneMat); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.06; g.add(ring);
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1.6, 72, 1, true), wallMat); wall.position.y = 0.8; g.add(wall);
    zone = { g, r, ring, wall };
  }
  zone.g.visible = !!at;
  if (at) { zone.g.position.set(at.x, floorAt(at.x, at.z), at.z); zone.g.scale.set(r, 1, r); zone.r = r; }
  propsView.zone = at ? [rd(at.x), rd(at.z), r] : null;
}
export function showPillar(at: Vec3 | null) {
  if (!pillar || pillar.parent !== levelRoot) {
    const geo = new THREE.CylinderGeometry(0.5, 0.5, 60, 16, 1, true); geo.translate(0, 30, 0);
    pillar = new THREE.Mesh(geo, pillarMat); pillar.renderOrder = 6; levelRoot.add(pillar);
  }
  pillar.visible = !!at; if (at) pillar.position.set(at.x, floorAt(at.x, at.z), at.z);
  propsView.pillar = at ? [rd(at.x), rd(at.y), rd(at.z)] : null;
}
export function animateZone(now: number, inside: boolean) {
  propsView.inside = inside;
  if (zone && zone.g.visible) { zoneMat.opacity = (inside ? 0.75 : 0.4) + Math.sin(now * 0.006) * 0.15; wallMat.opacity = inside ? 0.16 : 0.08; }
  if (pillar && pillar.visible) pillarMat.opacity = 0.16 + Math.sin(now * 0.004) * 0.06;
}
