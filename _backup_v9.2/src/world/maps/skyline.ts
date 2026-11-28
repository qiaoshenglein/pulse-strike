// 遭遇战地图「天穹升降站 · 全线」：A–D 四个区连成一张地图，分区流式加载（src/world/stream.ts）
//   A 山谷前哨 z [-80, 80] ─ B 峡谷公路 + 铁路桥 z [-340, -80] ─ C 反应堆冷却区 z [-470, -340] ─ D 升降站基座 x [58, 206]
// 任何时候只加载「当前区 + 相邻区」；B、D 没加载时用远景替身（从 C / D 往南看是深谷和峡谷口，从 B 往东北看是基座和吊塔）
// A、C 不需要替身：A 被峡谷的两次错台挡住，C 没加载时（玩家在 A）它在 420m 的雾以外
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3 } from '../../core/util';
import { M } from '../materials';
import { valleyMats } from '../materials2';
import { levelRoot, addCollider, boundaryWalls, colliders, LV, type Collider } from '../level';
import { createStream, type ZoneDef } from '../stream';
import { addClouds } from './common';
import { buildZoneA, zoneAExtras, addTether, TETHER, tetherCtl } from './outpost';
import { buildZoneB, zoneBExtras, C_SOUTH } from './canyon';
import { buildZoneC, zoneCExtras, kmat } from './cooling';
import { buildZoneD, zoneDExtras, D_EAST, R1, R2, RC, Y1, Y2, Y3 } from './skyport';
import { player, game } from '../../game/state';
import type { MapDef } from '../mapdef';

/** 远景替身：几何按材质合并，每种材质一次绘制；不投影 */
function proxy(parts: [THREE.Material, THREE.BufferGeometry][]) {
  const by = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const [m, g] of parts) { if (!by.has(m)) by.set(m, []); by.get(m)!.push(g.index ? g.toNonIndexed() : g); }
  const grp = new THREE.Group(); grp.name = 'proxy';
  for (const [m, gs] of by) { const mesh = new THREE.Mesh(mergeGeometries(gs, false)!, m); mesh.matrixAutoUpdate = false; grp.add(mesh); for (const g of gs) g.dispose(); }
  levelRoot.add(grp);
  return grp;
}
const bx = (m: THREE.Material, x: number, y0: number, z: number, w: number, h: number, d: number): [THREE.Material, THREE.BufferGeometry] => {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y0 + h / 2, z); return [m, g];
};
const cy = (m: THREE.Material, x: number, y0: number, z: number, r: number, h: number, seg = 24): [THREE.Material, THREE.BufferGeometry] => {
  const g = new THREE.CylinderGeometry(r, r, h, seg); g.translate(x, y0 + h / 2, z); return [m, g];
};

/** B 区替身：深谷（两壁 + 谷底）、铁路桥的轮廓、两端桥头堡、对岸的峡谷口与两侧山体 */
function proxyB() {
  const V = valleyMats(), K = kmat(), N = -250, P: [THREE.Material, THREE.BufferGeometry][] = [];
  P.push(bx(V.rock, 0, -40, N - 0.6, 600, 40, 1.2), bx(V.rock, 0, -40, C_SOUTH - 1, 600, 40, 2), bx(V.rock, 0, -41, (N + C_SOUTH) / 2, 600, 1, N - C_SOUTH));
  P.push(bx(V.concrete, 12, -1.5, (N + 3 + C_SOUTH - 2) / 2, 12, 1.5, N + 3 - C_SOUTH + 2), bx(K.rust, 12, 9, (N + 6 + C_SOUTH - 2) / 2, 12, 0.8, N + 6 - C_SOUTH + 2));
  for (const x of [6, 18]) { P.push(bx(K.rust, x, 9.8, (N + C_SOUTH) / 2, 0.5, 0.5, N - C_SOUTH), bx(K.rust, x, 0, (N + C_SOUTH) / 2, 0.5, 0.5, N - C_SOUTH)); for (let z = N + 3; z > C_SOUTH; z -= 8) P.push(bx(K.rust, x, 0, z, 0.45, 9.8, 0.45)); }
  for (const z of [N - 30, N - 61]) P.push(bx(V.concrete, 12, -40, z, 7, 38.5, 5));
  for (const x of [4.4, 19.6]) for (const z of [N + 2.5, C_SOUTH + 3]) P.push(bx(V.concrete, x, 0, z, 3.2, 13, 3.4));
  // 桥北头东侧的钢楼梯和平台（属于 B 区，但站在 C 区就能看到）：用 10 级粗台阶代替
  for (let i = 0; i < 10; i++) P.push(bx(M.darkMetal, 22.3, 0, -356.25 + i * 1.5, 1.8, (i + 1) * 0.98, 1.5));
  P.push(bx(M.darkMetal, 20.6, 9.5, C_SOUTH - 1.1, 5.2, 0.3, 1.8));
  P.push(bx(V.rock, -160, 0, N + 40, 200, 30, 80), bx(V.rock, 160, 0, N + 40, 200, 30, 80));
  P.push(bx(V.rock, -32.3, 0, -210, 51.4, 30, 80), bx(V.rock, 44.3, 0, -210, 27.4, 30, 80), bx(V.dirt, 12, -0.02, -210, 36, 0.04, 80));
  return proxy(P);
}
/** D 区替身：锚固核心与三层平台、两座吊塔、控制中心、维修机库、北墙、东崖 */
function proxyD() {
  const V = valleyMats(), K = kmat(), P: [THREE.Material, THREE.BufferGeometry][] = [];
  P.push(cy(K.white, TETHER.x, 0, TETHER.z, RC, Y3, 32), cy(K.grate, TETHER.x, Y1 - 0.4, TETHER.z, R1, 0.4, 40), cy(K.grate, TETHER.x, Y2 - 0.4, TETHER.z, R2, 0.4, 32));
  P.push(cy(M.glowCy, TETHER.x, Y1 - 0.32, TETHER.z, R1 + 0.03, 0.12, 40), cy(M.glowCy, TETHER.x, Y2 - 0.32, TETHER.z, R2 + 0.03, 0.12, 32));
  for (let k = 0; k < 12; k++) { const a = (15 + k * 30) * Math.PI / 180; P.push(cy(K.white, TETHER.x + Math.cos(a) * 25.5, 0, TETHER.z + Math.sin(a) * 25.5, 0.45, Y1 - 0.4, 8)); }
  for (const [x, z, h, jib, yaw] of [[104, -447, 42, 38, -0.5], [197, -418, 38, 34, 2.8]]) {
    P.push(bx(K.yellow, x, 0, z, 2, h, 2));
    const jg = new THREE.BoxGeometry(jib + 12, 1.2, 1.2); jg.translate((jib + 12) / 2 - 12, 1.8, 0);   // 吊臂 + 平衡臂（-12 ~ jib）
    jg.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw)); jg.translate(x, h, z); P.push([K.yellow, jg]);
  }
  P.push(bx(V.helDark, 186, 0, -452, 18, 10, 14), bx(K.blue, 186, 10, -452, 18.3, 0.5, 14.3));
  P.push(bx(M.orange, 195.5, 9, -357, 20, 0.6, 23), bx(M.orange, 205.3, 0, -357, 0.4, 9, 22));
  for (const x of [93, 101, 109]) P.push(bx(K.white, x, 0, -428, 5, 4.7, 5));
  P.push(bx(V.helPanel, 133.5, 0, -471.5, 154, 9, 3), bx(V.rock, D_EAST + 16, 0, -405, 30, 30, 140), bx(V.rock, D_EAST + 62, 0, -420, 64, 46, 300));
  return proxy(P);
}

/**
 * 战役用的两道闸门：A–B（07 号检查站，z = -79.4）和 C–D（冷却区东墙，x = 56.6）。
 * 遭遇战里一直开着；战役开始时关上，任务脚本用 'open:AB' / 'open:CD' 事件打开（门板 2.5 秒升起，然后移除碰撞体、重建导航）。
 * 门板与碰撞体都不属于任何分区：分区卸载 / 重新加载都不会影响它们
 */
function makeGates(invalidate: () => void) {
  const V = valleyMats();
  const mk = (cx: number, cz: number, w: number, d: number, h: number, raise: number) => {
    const g = new THREE.Group(); g.position.set(cx, 0, cz); levelRoot.add(g);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), V.gate); plate.position.y = h / 2; plate.castShadow = true; plate.receiveShadow = true; g.add(plate);
    const stripeW = w >= d ? w : 0.06, stripeD = w >= d ? 0.06 : d;
    for (const s of [-1, 1]) { const st = new THREE.Mesh(new THREE.BoxGeometry(stripeW, 0.28, stripeD), V.redGlow); st.position.set(w >= d ? 0 : s * (w / 2 + 0.03), h / 2, w >= d ? s * (d / 2 + 0.03) : 0); g.add(st); }
    return { g, cx, cz, w, d, h, raise, col: null as Collider | null, t: -1, open: true };
  };
  const gates = { AB: mk(0, -79.4, 16, 1.2, 8.4, 7.4), CD: mk(56.6, -400, 1.2, 12, 7.2, 6.6) };
  const close = (k: keyof typeof gates) => {
    const G = gates[k]; G.open = false; G.t = -1; G.g.position.y = 0; G.g.visible = true;
    if (!G.col) { addCollider(G.cx - G.w / 2, 0, G.cz - G.d / 2, G.cx + G.w / 2, G.h, G.cz + G.d / 2); G.col = colliders[colliders.length - 1]; }
    invalidate();
  };
  const open = (k: keyof typeof gates, instant: boolean) => {
    const G = gates[k]; if (G.open) return; G.open = true;
    if (instant) { G.t = -1; G.g.position.y = G.raise; G.g.visible = false; removeCol(G); }
    else G.t = 0;   // 动画结束时再移除碰撞体
  };
  const removeCol = (G: typeof gates.AB) => { if (!G.col) return; const i = colliders.indexOf(G.col); if (i >= 0) colliders.splice(i, 1); G.col = null; invalidate(); };
  const update = (dt: number) => {
    for (const G of Object.values(gates)) {
      if (G.t < 0) continue;
      G.t += dt; const k = Math.min(1, G.t / 2.5); G.g.position.y = G.raise * k * k * (3 - 2 * k);
      if (G.t > 0.8) removeCol(G);   // 门升到约 1.5m 以后就放人过去
      if (k >= 1) { G.t = -1; G.g.visible = false; }
    }
  };
  for (const k of ['AB', 'CD'] as const) { gates[k].g.visible = false; gates[k].g.position.y = gates[k].raise; }
  return { close, open, update, gates };
}

export function buildSkyline(): MapDef {
  LV.aoBound = 90;
  const V = valleyMats();
  // ---------- 全图共用：边界、L 形地图的东南空白区挡块、缆绳、云 ----------
  boundaryWalls(131, 275, 40, -195, 75);       // x ∈ [-56, 206]，z ∈ [-470, 80]
  addCollider(56, 0, -340, 208, 40, 82);       // A / B 东边（x > 56、z > -340）没有地图
  const animTether = addTether('auto');
  const animClouds = addClouds(16, 0xffffff, 0.85, 90, 150);
  const pB = proxyB(), pD = proxyD();
  const zones: ZoneDef[] = [
    { id: 'A', name: 'A 区 · 山谷前哨', rect: [-56, -80, 56, 80], neighbors: ['B'], build: () => buildZoneA(true), extras: (c) => zoneAExtras(c.LIFT, false) },
    { id: 'B', name: 'B 区 · 峡谷公路', rect: [-56, -340, 56, -80], neighbors: ['A', 'C'], build: () => buildZoneB(true, false), extras: (c) => { zoneBExtras(c.LIFT); }, proxy: pB },
    { id: 'C', name: 'C 区 · 反应堆冷却区', rect: [-56, -470, 58, -340], neighbors: ['B', 'D'], build: () => { buildZoneC(true); }, extras: () => zoneCExtras(false, false) },
    { id: 'D', name: 'D 区 · 升降站基座', rect: [58, -470, 206, -340], neighbors: ['C'], build: () => buildZoneD(), extras: (d) => zoneDExtras(d, false), proxy: pD },
  ];
  const def: MapDef = {
    id: 'skyline', name: '天穹升降站 · 全线',
    playerStart: new V3(0, 0, 71), playerYaw: -0.2,
    bounds: { x: 131, z: 275, cx: 75, cz: -195 }, airAlt: [6, 20],
    groundSpawns: [], airSpawns: [], waypoints: [],   // 由流式加载按已加载的分区生成
    spawnDist: [28, 62], hunt: true,
    pickups: [[-32, 24], [24, 42], [-8, -6], [30, -38], [-40, -55], [12, 64],
      [-10, -96], [-14, -132], [14, -170], [-3.5, -206], [26, -236], [12, -296],
      [-8, -360], [44, -360], [-28, -400], [20, -420], [-36, -446], [40, -455],
      [64, -400], [100, -455], [100, -380], [150, -342.5], [180, -430], [190, -356]],
    waves: [
      { roster: ['guard', 'guard', 'drone', 'guard', 'crawler', 'crawler', 'guard'], maxActive: 4 },
      { roster: ['guard', 'shield', 'rocket', 'drone', 'guard', 'medic', 'mortar', 'guard', 'drone'], maxActive: 5 },
      { roster: ['shield', 'rocket', 'guard', 'crawler', 'crawler', 'crawler', 'phantom', 'drone', 'mortar', 'guard', 'medic', 'guard', 'rocket'], maxActive: 6 },
      { roster: ['shield', 'rocket', 'mortar', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'medic', 'shield', 'rocket', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'shield', 'guard'], maxActive: 7 },
      { roster: ['rocket', 'shield', 'mortar', 'rocket', 'guard', 'phantom', 'medic', 'crawler', 'crawler', 'crawler', 'drone', 'drone', 'shield', 'rocket', 'mortar', 'guard', 'phantom', 'drone', 'shield', 'medic', 'guard'], maxActive: 7 },
      { roster: ['shield', 'shield', 'rocket', 'mortar', 'phantom', 'guard', 'crawler', 'crawler', 'crawler', 'crawler', 'medic', 'drone', 'drone', 'rocket', 'rocket', 'mortar', 'phantom', 'guard', 'guard', 'shield', 'medic', 'drone', 'guard'], maxActive: 8 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x2f6fd0, skyHor: 0xcfe4f4, skyBot: 0x9fae8a, sunDir: [0.5, 0.58, 0.55], sunColor: 0xfff0d8, sunInt: 3.0, sunGlow: [1.0, 0.85, 0.6],
      hemiSky: 0xc4dcff, hemiGround: 0x7d8a5a, hemiInt: 0.6, envGround: 0x7d8a5a, envInt: 0.65,
      fog: 0xc3d7e6, fogNear: 80, fogFar: 420, exposure: 1.05, bloom: 0.45, aurora: 0, stars: 0, shadowSize: 42, shadowFollow: true,
    },
    menuCam: { center: new V3(4, 6, -4), radius: 52, height: 26 },
    animate() { /* 下面替换 */ },
    reset() { /* 下面替换 */ },
  };
  const stream = createStream(def, zones, { chunk: 80, budgetMs: 4, keepAlive: 6 });
  stream.init(def.playerStart.x, def.playerStart.z);
  const gates = makeGates(() => stream.invalidate());
  // 每局开始：闸门全开（遭遇战）、换回出生区；战役开始后再由 'campaign:start' 关上
  def.reset = () => { gates.open('AB', true); gates.open('CD', true); tetherCtl.podsHidden = false; stream.flush(def.playerStart.x, def.playerStart.z); };
  def.ensureLoaded = (x: number, z: number) => stream.flush(x, z);
  def.event = (name: string) => {
    if (name === 'campaign:start') { gates.close('AB'); gates.close('CD'); }
    else if (name === 'campaign:end') { gates.open('AB', true); gates.open('CD', true); tetherCtl.podsHidden = false; }
    else if (name === 'open:AB') gates.open('AB', false);
    else if (name === 'open:CD') gates.open('CD', false);
    else if (name === 'pods:hide') tetherCtl.podsHidden = true;
    else if (name === 'pods:show') tetherCtl.podsHidden = false;
  };
  // 游玩中：换区放在每帧最前面（preUpdate），保证玩家被传送进未加载的分区时先加载、再移动；菜单与结算画面里在 animate 里换区
  def.preUpdate = (dt: number) => { stream.update(dt, performance.now()); gates.update(dt); };
  def.animate = (dt: number, now: number) => {
    if (game.mode !== 'play') stream.update(dt, now);
    const t = now * 0.001;
    const [fx, fz] = focusXZ(def); animTether(dt, fx, fz);
    animClouds(dt);
    V.redGlow.emissiveIntensity = Math.sin(t * 3.2) > 0.2 ? 4 : 0.8;
    M.glowCy.emissiveIntensity = 2.8 + Math.sin(t * 2.2) * 0.6;
  };
  (def as any).stream = stream;   // 调试：__pulse.map.stream.stats()
  return def;
}
const focusXZ = (def: MapDef): [number, number] => game.mode === 'menu' ? [def.menuCam.center.x, def.menuCam.center.z] : [player.pos.x, player.pos.z];
