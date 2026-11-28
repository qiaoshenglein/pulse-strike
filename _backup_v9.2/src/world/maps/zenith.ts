// 地图：零点平台（天穹升降站顶层，第 5 章最终 Boss 场地；也能作为遭遇战地图）
// 直径 60m 的圆形平台，悬在云海上方 2200m。中央是缆绳锚点（织机·主宰悬在它上方），缆绳从正中间穿过平台继续通向轨道
//   内圈（r < 22）：4 根掩体柱（r 11.5，正南那根挡在上行信标与 Boss 之间）、4 座护盾发生塔的底座（r 19.5，斜 45°）、上行信标（正南 r 15.5）
//   外圈（22 < r < 30）：12 块弧形甲板。第三阶段坍塌：甲板依次坠入云海，平台边界从 r 30 收到 r 22
// 物理地面在 y = 0：平台边缘外用一圈碰撞体条带封住（坍塌后再加一圈），所以不会掉下去
import * as THREE from 'three';
import { V3, mat4, rand, mulberry32 } from '../../core/util';
import { M } from '../materials';
import { cloudTex } from '../textures';
import { pushGeo, box, cyl, column, addCollider, colliders, finalizeLevel, levelRoot, LV, type Collider } from '../level';
import { buildNav, autoPoints } from '../nav';
import { player } from '../../game/state';
import { actors } from '../../game/actors';
import { enemies } from '../../enemies/registry';
import { sign } from './common';
import type { MapDef } from '../mapdef';

const R_OUT = 30, R_IN = 22;
export const ZENITH = {
  beacon: new V3(0, 0, 15.5),
  pylons: [45, 135, 225, 315].map(d => new V3(Math.cos(d * Math.PI / 180) * 19.5, 0, Math.sin(d * Math.PI / 180) * 19.5)),
  covers: [0, 90, 180, 270].map(d => new V3(Math.cos(d * Math.PI / 180) * 11.5, 0, Math.sin(d * Math.PI / 180) * 11.5)),
};
let ZM: any = null;
const zmat = () => (ZM ||= {
  deck: new THREE.MeshStandardMaterial({ color: 0xcfd6de, metalness: 0.35, roughness: 0.5 }),
  deckDark: new THREE.MeshStandardMaterial({ color: 0x3a414b, metalness: 0.6, roughness: 0.45 }),
  outer: new THREE.MeshStandardMaterial({ color: 0xb9c1cb, metalness: 0.35, roughness: 0.55, side: THREE.DoubleSide }),
  pillar: new THREE.MeshStandardMaterial({ color: 0x2c3138, metalness: 0.55, roughness: 0.4 }),
  white: new THREE.MeshStandardMaterial({ color: 0xeef0f2, roughness: 0.5 }),
  red: new THREE.MeshStandardMaterial({ color: 0xd8382f, roughness: 0.5 }),
  sea: new THREE.MeshBasicMaterial({ color: 0xdfe5ee }),
});

/** 圆外一圈碰撞体：沿 z 切成 0.5m 宽的条带，每条在圆的左右两侧各放一块（条带中线处的弦长；和真实圆的误差 < 0.3m），高 8m */
function ringWall(r: number, outer: number, tag?: string): Collider[] {
  const out: Collider[] = [], S = 0.5, n = Math.ceil(2 * outer / S);
  for (let i = 0; i < n; i++) {
    const za = -outer + i * S, zb = za + S, zc = (za + zb) / 2, hw = Math.abs(zc) < r ? Math.sqrt(r * r - zc * zc) : 0;
    const parts = hw > 0 ? [[-outer - 2, -hw], [hw, outer + 2]] : [[-outer - 2, outer + 2]];
    for (const [x0, x1] of parts) { addCollider(x0, 0, za, x1, 8, zb); const c = colliders[colliders.length - 1]; if (tag) c.zone = tag; out.push(c); }
  }
  return out;
}

export function buildZenith(): MapDef {
  LV.aoBound = 32; LV.aoRect = null;
  const Z = zmat(), rr = mulberry32(2048);
  // ---------- 内圈甲板（静态合并）----------
  cyl(0, -3, 0, R_IN, R_IN - 1.2, 3, Z.deck, 72);
  for (const [r, w] of [[6.2, 0.18], [13.8, 0.14], [21.6, 0.2]] as [number, number][]) pushGeo(new THREE.RingGeometry(r - w, r, 96).rotateX(-Math.PI / 2), M.glowCy, mat4([0, 0.02, 0]));
  for (let k = 0; k < 24; k++) { const a = k / 24 * Math.PI * 2; box(Math.cos(a) * 14, 0, Math.sin(a) * 14, 0.12, 0.015, 15.5, Z.deckDark, false, [0, -a * 180 / Math.PI + 90, 0]); }
  pushGeo(new THREE.CylinderGeometry(R_IN + 0.05, R_IN - 1.2, 0.5, 72, 1, true), Z.deckDark, mat4([0, -0.3, 0]));
  // 中央锚点（缆绳穿过）
  column(0, 0, 0, 3.2, 1.4, Z.pillar, 32); cyl(0, 1.4, 0, 3.4, 3.4, 0.12, M.glowCy, 32); cyl(0, 1.52, 0, 2.2, 2.6, 0.5, Z.deckDark, 32, null);
  // 掩体柱（2.2 × 2.2，高 4.6，带青色灯带）
  for (const c of ZENITH.covers) {
    box(c.x, 0, c.z, 2.2, 4.6, 2.2, Z.pillar); box(c.x, 4.6, c.z, 2.5, 0.25, 2.5, Z.white, false);
    for (const y of [1.2, 3.2]) box(c.x, y, c.z, 2.24, 0.12, 2.24, M.glowCy, false);
  }
  // 护盾发生塔底座 + 上行信标底座
  for (const p of ZENITH.pylons) { cyl(p.x, 0, p.z, 1.8, 2.0, 0.18, Z.deckDark, 24); pushGeo(new THREE.RingGeometry(1.75, 1.9, 32).rotateX(-Math.PI / 2), M.glowCy, mat4([p.x, 0.2, p.z])); }
  { const b = ZENITH.beacon; cyl(b.x, 0, b.z, 1.2, 1.4, 0.3, Z.deckDark, 24); column(b.x + 2.6, 0, b.z + 0.4, 0.18, 6, Z.white, 10); box(b.x + 2.6, 6, b.z + 0.4, 0.5, 0.5, 0.5, M.glowCy, false); }
  sign('零点 · ZENITH', 0, 0.03, 25.5, 6, 1.2, 0, '#58f3ff').rotation.set(-Math.PI / 2, 0, 0);
  // 南侧货运电梯的到站平台（第 4 章坐上来的那台）：在平台边界外，只是外观
  box(0, -0.6, 34.2, 8.4, 0.6, 8.4, Z.deckDark, false); for (const s of [-1, 1]) for (const z of [30.4, 38]) box(s * 3.9, 0, z, 0.3, 2.4, 0.3, M.orange, false);
  // ---------- 远景：云海、远处的缆绳上下段 ----------
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), Z.sea); sea.rotation.x = -Math.PI / 2; sea.position.y = -90; levelRoot.add(sea);
  finalizeLevel(Infinity);
  // ---------- 外圈甲板（12 块，可坠落）----------
  const segs: { g: THREE.Group; t: number; v: number; w: THREE.Vector3; delay: number }[] = [];
  for (let k = 0; k < 12; k++) {
    const g = new THREE.Group(), a0 = k / 12 * Math.PI * 2 + 0.006, al = Math.PI * 2 / 12 - 0.012;
    const top = new THREE.Mesh(new THREE.LatheGeometry([new THREE.Vector2(R_OUT, -2.6), new THREE.Vector2(R_OUT, 0), new THREE.Vector2(R_IN + 0.02, 0), new THREE.Vector2(R_IN + 0.02, -2.2)], 6, a0, al), Z.outer);
    top.receiveShadow = true; top.castShadow = true; g.add(top);
    const rim = new THREE.Mesh(new THREE.LatheGeometry([new THREE.Vector2(R_OUT + 0.03, -0.35), new THREE.Vector2(R_OUT + 0.03, -0.15)], 6, a0, al), M.glowCy); g.add(rim);
    const am = a0 + al / 2; const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.02, 7.4), Z.red);
    stripe.position.set(Math.cos(am) * (R_IN + R_OUT) / 2, 0.01, Math.sin(am) * (R_IN + R_OUT) / 2); stripe.rotation.y = -am + Math.PI / 2; g.add(stripe);
    levelRoot.add(g); segs.push({ g, t: -1, v: 0, w: new V3((rand() - 0.5) * 0.6, 0, (rand() - 0.5) * 0.6), delay: 0 });
  }
  // ---------- 缆绳（中心穿过平台）+ 云 ----------
  const beamMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 4.2, 5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  const haloMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.12, 0.45, 0.55), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
  const tether = new THREE.Group(); levelRoot.add(tether);
  for (const [y0, y1] of [[15, 900], [-600, -0.5]]) {
    const L = y1 - y0, c = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, L, 16, 1, true), beamMat); c.position.y = (y0 + y1) / 2; c.userData.y0 = c.position.y; tether.add(c);
    const h = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, L, 16, 1, true), haloMat); h.position.y = (y0 + y1) / 2; h.userData.y0 = h.position.y; tether.add(h);
  }
  const ct = cloudTex(), clouds: THREE.Sprite[] = [];
  for (let i = 0; i < 40; i++) {
    const sm = new THREE.SpriteMaterial({ map: ct, color: 0xffffff, transparent: true, depthWrite: false, fog: true, opacity: 0.75 + rr() * 0.25 }); sm.userData.disposable = true;
    const s = new THREE.Sprite(sm), a = rr() * Math.PI * 2, r = 60 + rr() * 420, sc = 80 + rr() * 140;
    s.position.set(Math.cos(a) * r, -95 + rr() * 30, Math.sin(a) * r); s.scale.set(sc, sc * 0.45, 1); levelRoot.add(s); clouds.push(s);
  }
  // 战役结尾：留在平台上的织机残余核心
  const remnant = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), new THREE.MeshStandardMaterial({ color: 0x06222a, emissive: 0x58f3ff, emissiveIntensity: 2.5, flatShading: true }));
  remnant.scale.set(1, 1.5, 1); remnant.visible = false; levelRoot.add(remnant);

  const def: MapDef = {
    id: 'zenith', name: '零点平台',
    playerStart: new V3(0, 0, 26), playerYaw: 0,
    bounds: { x: 32, z: 32 }, airAlt: [7, 18],
    groundSpawns: [], airSpawns: [], waypoints: [],
    spawnDist: [14, 999], hunt: false,
    pickups: [[-18, 9], [18, 9], [-18, -9], [18, -9]],
    waves: [
      { roster: ['guard', 'guard', 'drone', 'rocket', 'guard', 'crawler', 'crawler'], maxActive: 4 },
      { roster: ['shield', 'rocket', 'drone', 'medic', 'phantom', 'guard', 'crawler', 'crawler', 'mortar', 'drone'], maxActive: 5 },
      { roster: ['shield', 'shield', 'rocket', 'rocket', 'phantom', 'medic', 'drone', 'drone', 'crawler', 'crawler', 'crawler', 'mortar', 'guard'], maxActive: 6 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x0a1638, skyHor: 0xf0b48c, skyBot: 0xdfe5ee, sunDir: [-0.6, 0.16, -0.78], sunColor: 0xffc8a0, sunInt: 2.6, sunGlow: [1.6, 0.8, 0.45],
      hemiSky: 0x8ea6dc, hemiGround: 0xe6e2dc, hemiInt: 0.85, envGround: 0xdfe5ee, envInt: 0.75,
      fog: 0xdfe5ee, fogNear: 140, fogFar: 700, exposure: 1.05, bloom: 0.55, aurora: 0, stars: 0.5, shadowSize: 36, shadowFollow: false,
    },
    menuCam: { center: new V3(0, 8, 0), radius: 38, height: 14 },
    arena: { r: R_OUT, rIn: R_IN, collapsed: false, beacon: ZENITH.beacon, pylons: ZENITH.pylons, covers: ZENITH.covers },
    animate(dt: number, now: number) {
      const t = now * 0.001;
      M.glowCy.emissiveIntensity = 2.8 + Math.sin(t * 2.2) * 0.6;
      beamMat.opacity = tetherK * (0.85 + Math.sin(t * 7) * 0.1 * (tetherBreak >= 0 ? 4 : 1));
      haloMat.opacity = tetherK * 0.6;
      if (tetherBreak >= 0) { tetherBreak += dt; tetherK = Math.max(0, 1 - tetherBreak / 4) * (Math.sin(tetherBreak * 40) > -0.3 ? 1 : 0.2); tether.children.forEach((c, i) => { if (i < 2) c.position.y += dt * tetherBreak * 30; }); }
      for (const s of clouds) { s.position.x += dt * 2.5; if (s.position.x > 480) s.position.x = -480; }
      for (const s of segs) {
        if (s.t < 0) continue;
        s.t += dt; if (s.t < s.delay) { s.g.position.x = (rand() - 0.5) * 0.08; continue; }
        s.v += 14 * dt; s.g.position.y -= s.v * dt; s.g.rotation.x += s.w.x * dt; s.g.rotation.z += s.w.z * dt;
        if (s.g.position.y < -120) s.g.visible = false;
      }
      if (remnant.visible) { remnant.rotation.y += dt * 0.9; remnant.position.y = 1.4 + Math.sin(t * 1.7) * 0.12; }
    },
  };
  // ---------- 边界与坍塌 ----------
  ringWall(R_OUT + 0.4, R_OUT + 1);
  let inner: Collider[] = [];
  let tetherK = 1, tetherBreak = -1;
  const rebuild = () => {
    buildNav(def.bounds.x, def.bounds.z);
    const wp = autoPoints(5, 1, 3), gs = autoPoints(6, 2, 4), mid = (def.airAlt[0] + def.airAlt[1]) / 2;
    def.waypoints.length = 0; def.waypoints.push(...wp); def.groundSpawns.length = 0; def.groundSpawns.push(...gs);
    def.airSpawns.length = 0; def.airSpawns.push(...gs.filter((_, i) => i % 2 === 0).map(p => new V3(p.x, mid, p.z)));
  };
  /** 外圈坍塌：把站在外圈的单位挪进内圈，加内圈边界，重建导航 */
  const collapse = (instant: boolean) => {
    if (def.arena!.collapsed) return; def.arena!.collapsed = true;
    segs.forEach((s, k) => { s.t = 0; s.v = 0; s.delay = instant ? 0 : 0.3 + ((k * 5) % 12) * 0.18; if (instant) s.g.visible = false; });
    const pull = (p: THREE.Vector3) => { const r = Math.hypot(p.x, p.z); if (r > R_IN - 1.2) { const k = (R_IN - 1.6) / (r || 1); p.x *= k; p.z *= k; } };
    for (const a of actors) if (a.active) pull(a.pos);   // 本机玩家、远端角色、AI 队友
    for (const e of enemies) if (e.alive && !e.type.flying) pull(e.pos);
    inner = ringWall(R_IN + 0.2, R_OUT + 1, '#collapse');
    rebuild();
  };
  const restore = () => {
    def.arena!.collapsed = false;
    for (const c of inner) { const i = colliders.indexOf(c); if (i >= 0) colliders.splice(i, 1); } inner = [];
    for (const s of segs) { s.t = -1; s.v = 0; s.g.position.set(0, 0, 0); s.g.rotation.set(0, 0, 0); s.g.visible = true; }
    tetherK = 1; tetherBreak = -1; for (const c of tether.children) c.position.y = c.userData.y0;
    remnant.visible = false;
    rebuild();
  };
  def.event = (name: string) => {
    if (name === 'collapse') collapse(false);
    else if (name === 'collapse:instant') collapse(true);
    else if (name === 'restore' || name === 'campaign:end') restore();
    else if (name === 'tether:break') tetherBreak = 0;
    else if (name === 'bossDown') { remnant.position.set(0, 1.4, 4.5); remnant.visible = true; }
  };
  def.reset = () => restore();
  return def;
}
