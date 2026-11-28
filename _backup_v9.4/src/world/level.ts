// 关卡构建工具：盒体/圆柱/建筑等程序化建模函数 + 碰撞体 + 静态几何合并 + 地图卸载
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3, rand, mat4 } from '../core/util';
import { scene } from '../core/render';
import { M } from './materials';

export interface Collider { min: THREE.Vector3; max: THREE.Vector3; dyn?: boolean; zone?: string }   // dyn：移动平台（不参与导航栅格）；zone：所属分区（流式加载卸载时按它移除）
/** 当前地图的所有物体都挂在 levelRoot 下，切换地图时整体卸载 */
export const levelRoot = new THREE.Group(); levelRoot.name = 'level'; scene.add(levelRoot);
const buckets = new Map<any, any[]>();     // 材质 -> 几何体列表
export const colliders: Collider[] = [];   // 轴对齐包围盒碰撞体
/** 地图构建参数：接地阴影只在可活动范围内生成（远景建筑不需要） */
export const LV = { aoBound: 40, aoRect: null as number[] | null };   // aoRect = [x0, z0, x1, z1]：设置后按这个矩形生成接地阴影（偏心 / 狭长的分区用）
/** 不投射阴影的材质（如需要透光的大屋顶、远山） */
export const NO_SHADOW = new Set<any>();

/** 把几何体（变换后）放进材质桶；keepColor=true 时保留顶点色（顶点色材质专用） */
export function pushGeo(geo, mat, matrix, keepColor = false) {
  let g = geo.index ? geo.toNonIndexed() : geo;
  const keep = keepColor ? ['position', 'normal', 'uv', 'color'] : ['position', 'normal', 'uv'];
  for (const k of Object.keys(g.attributes)) if (!keep.includes(k)) g.deleteAttribute(k);
  if (matrix) g.applyMatrix4(matrix);
  if (!buckets.has(mat)) buckets.set(mat, []);
  buckets.get(mat)!.push(g);
}
// 贴图按世界尺寸缩放 UV，保证纹理密度一致
export function boxGeo(w, h, d, texScale) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (!texScale) return g;
  const uv = g.attributes.uv, dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  const o = rand() * 4;
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
    const i = f * 4 + k; uv.setXY(i, uv.getX(i) * dims[f][0] / texScale + o, uv.getY(i) * dims[f][1] / texScale);
  }
  return g;
}
export const TEXSCALE = new Map<any, number>([[M.floor, 4], [M.plasterA, 4], [M.plasterB, 4], [M.plasterC, 4], [M.stone, 2], [M.roof, 2], [M.crate, 1.4], [M.orange, 2], [M.glass, 0]]);
const texScaleOf = (mat) => TEXSCALE.has(mat) ? TEXSCALE.get(mat) : 1;
/** 给几何体刷上统一顶点色 */
export function paintGeo(g: THREE.BufferGeometry, color: number) {
  const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
// 接地阴影（烘焙式 AO）：落地物体四周画一圈由深到透明的渐变，让物体"坐"在地面上
export const AO = { pos: [] as number[], uv: [] as number[] };
export function aoFootprint(x, z, w, d, width) {
  const x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2, y = 0.004, o = width;
  const quad = (a, b, c, dd) => {   // a,b 内边（v=0），c,dd 外边（v=1）
    AO.pos.push(...a, ...c, ...b, ...b, ...c, ...dd); AO.uv.push(0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1);
  };
  quad([x0, y, z1], [x1, y, z1], [x0 - o, y, z1 + o], [x1 + o, y, z1 + o]);
  quad([x1, y, z0], [x0, y, z0], [x1 + o, y, z0 - o], [x0 - o, y, z0 - o]);
  quad([x0, y, z0], [x0, y, z1], [x0 - o, y, z0 - o], [x0 - o, y, z1 + o]);
  quad([x1, y, z1], [x1, y, z0], [x1 + o, y, z1 + o], [x1 + o, y, z0 - o]);
}
const inAo = (x, z) => LV.aoRect ? (x > LV.aoRect[0] && x < LV.aoRect[2] && z > LV.aoRect[1] && z < LV.aoRect[3]) : (Math.abs(x) < LV.aoBound && Math.abs(z) < LV.aoBound);
export const addCollider = (x0, y0, z0, x1, y1, z1) => colliders.push({ min: new V3(x0, y0, z0), max: new V3(x1, y1, z1) });
/** 盒体：x,z 为中心，y 为底面高度 */
export function box(x, y, z, w, h, d, mat, collide = true, e: number[] | null = null) {
  pushGeo(boxGeo(w, h, d, texScaleOf(mat)), mat, mat4([x, y + h / 2, z], e || [0, 0, 0]));
  if (y === 0 && h > 0.4 && !e && mat !== M.floor && inAo(x, z)) aoFootprint(x, z, w, d, h > 4 ? 1.1 : 0.5);
  if (collide && !e) addCollider(x - w / 2, y, z - d / 2, x + w / 2, y + h, z + d / 2);
}
/** 顶点色盒体（集装箱等同材质多颜色的物体，合并后仍是一次绘制） */
export function cbox(x, y, z, w, h, d, mat, color: number, collide = true) {
  pushGeo(paintGeo(boxGeo(w, h, d, texScaleOf(mat)), color), mat, mat4([x, y + h / 2, z]), true);
  if (y === 0 && h > 0.4 && inAo(x, z)) aoFootprint(x, z, w, d, h > 4 ? 1.1 : 0.5);
  if (collide) addCollider(x - w / 2, y, z - d / 2, x + w / 2, y + h, z + d / 2);
}
export function cyl(x, y, z, rt, rb, h, mat, seg = 16, e: number[] | null = null) {
  pushGeo(new THREE.CylinderGeometry(rt, rb, h, seg), mat, mat4([x, y + h / 2, z], e || [0, 0, 0]));
}
/** 立柱/圆罐：带方形碰撞体（边长取直径的 0.9） */
export function column(x, y, z, r, h, mat, seg = 16, collide = true) {
  cyl(x, y, z, r, r, h, mat, seg);
  if (y === 0 && h > 0.4 && inAo(x, z)) aoFootprint(x, z, r * 1.6, r * 1.6, Math.min(1.1, r * 0.8));
  if (collide) { const k = r * 0.9; addCollider(x - k, y, z - k, x + k, y + h, z + k); }
}
const _ya = new THREE.Vector3(0, 1, 0);
/** 两点之间的梁（方梁或圆管），用于吊机桁架、管线、拉索 */
export function strut(a: number[], b: number[], w: number, mat, round = false, d = w) {
  const A = new V3(a[0], a[1], a[2]), B = new V3(b[0], b[1], b[2]), dir = B.clone().sub(A), L = dir.length();
  const g = round ? new THREE.CylinderGeometry(w, w, L, 10) : boxGeo(w, L, d, texScaleOf(mat));
  const q = new THREE.Quaternion().setFromUnitVectors(_ya, dir.normalize());
  pushGeo(g, mat, new THREE.Matrix4().compose(A.add(B).multiplyScalar(0.5), q, new V3(1, 1, 1)));
}
/** 楼梯：从 (x,z) 出发沿 (dx,dz) 方向，每级升高 rise、进深 run；每一级都是实心台阶（角色可自动跨上 0.55m 以内的台阶） */
export function stairs(x, z, dx, dz, width, steps, rise, run, mat, y0 = 0) {
  for (let i = 0; i < steps; i++) {
    const h = y0 + (i + 1) * rise, cx = x + dx * run * (i + 0.5), cz = z + dz * run * (i + 0.5);
    box(cx, 0, cz, dx !== 0 ? run : width, h, dz !== 0 ? run : width, mat);
  }
}
/** 平台（可走上去、下面可穿行）：薄板 + 四角立柱 */
export function platform(x, y, z, w, d, mat, postMat, thick = 0.3, posts = true) {
  box(x, y - thick, z, w, thick, d, mat);
  if (posts) for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(x + sx * (w / 2 - 0.2), 0, z + sz * (d / 2 - 0.2), 0.25, y - thick, 0.25, postMat);
}
/** 栏杆（视觉，不带碰撞） */
export function railing(x0, z0, x1, z1, y, mat) {
  const L = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(L / 1.5));
  strut([x0, y + 1.0, z0], [x1, y + 1.0, z1], 0.05, mat, true);
  strut([x0, y + 0.5, z0], [x1, y + 0.5, z1], 0.035, mat, true);
  for (let i = 0; i <= n; i++) { const t = i / n; cyl(x0 + (x1 - x0) * t, y, z0 + (z1 - z0) * t, 0.04, 0.04, 1.0, mat, 6); }
}
/** 隐形边界墙 */
export function boundaryWalls(bx: number, bz: number, h = 40, cz = 0, cx = 0) {
  const z0 = cz - bz, z1 = cz + bz, x0 = cx - bx, x1 = cx + bx;
  addCollider(x0 - 2, 0, z0 - 2, x1 + 2, h, z0); addCollider(x0 - 2, 0, z1, x1 + 2, h, z1 + 2);
  addCollider(x0 - 2, 0, z0, x0, h, z1); addCollider(x1, 0, z0, x1 + 2, h, z1);
}
// 三棱柱（坡屋顶），沿 X 轴
export function prismGeo(len, halfW, h) {
  const L = len / 2, P = [[-L, 0, -halfW], [L, 0, -halfW], [L, h, 0], [-L, h, 0], [-L, 0, halfW], [L, 0, halfW]];
  const pos: number[] = [], uv: number[] = []; const sl = Math.hypot(halfW, h) / 2;
  const quad = (a, b, c, d) => { [[a, 0, 0], [c, len / 2, sl], [b, len / 2, 0], [a, 0, 0], [d, 0, sl], [c, len / 2, sl]].forEach(([i, u, v]) => { pos.push(...P[i]); uv.push(u, v); }); };
  quad(0, 1, 2, 3); quad(5, 4, 3, 2);
  [[0, 4, 3], [1, 2, 5]].forEach(t => t.forEach(i => { pos.push(...P[i]); uv.push(P[i][2], P[i][1]); }));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals(); return g;
}
// ---------- 建筑：face 为朝向广场中心的立面法线 ----------
export const FABS = [M.fabR, M.fabT, M.fabY];
export function building(cx, cz, w, d, h, mat, face: 'n' | 's' | 'e' | 'w', opt: { seed?: number; roof?: boolean; awnings?: boolean } = {}) {
  box(cx, 0, cz, w, h, d, mat);
  // 立面坐标系：沿立面方向 t，法线 n
  const n = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] }[face];
  const t = [n[1] !== 0 ? 1 : 0, n[0] !== 0 ? 1 : 0];
  const len = n[0] !== 0 ? d : w, depth = n[0] !== 0 ? w : d;
  const fx = cx + n[0] * depth / 2, fz = cz + n[1] * depth / 2;   // 立面中心
  const along = (s, out, y, sw, sh, sd, m, col = false) => {   // s 沿立面偏移，out 外凸距离
    const x = fx + t[0] * s + n[0] * out, z = fz + t[1] * s + n[1] * out;
    const W = t[0] ? sw : sd, D = t[1] ? sw : sd;
    box(x, y, z, W, sh, D, m, col);
  };
  // 勒脚 / 腰线 / 檐口
  box(cx, 0, cz, w + 0.3, 0.7, d + 0.3, M.stone, false);
  if (h > 5) box(cx, 3.5, cz, w + 0.22, 0.24, d + 0.22, M.stone, false);
  box(cx, h - 0.45, cz, w + 0.5, 0.45, d + 0.5, M.stone, false);
  box(cx, h, cz, w + 0.1, 0.6, d + 0.1, mat, false);
  // 坡屋顶
  if (opt.roof !== false) {
    const along_x = w >= d, L = along_x ? w : d, H = along_x ? d : w;
    const g = prismGeo(L + 0.6, H / 2 + 0.35, Math.min(3.2, H * 0.42));
    pushGeo(g, M.roof, mat4([cx, h + 0.6, cz], [0, along_x ? 0 : 90, 0]));
  }
  // 窗户（上层）
  const floors: number[] = [];
  for (let y = 4.4; y + 2.4 < h; y += 3.1) floors.push(y);
  const cols = Math.max(1, Math.floor((len - 2) / 2.9));
  for (let i = 0; i < cols; i++) {
    const s = -((cols - 1) * 2.9) / 2 + i * 2.9;
    for (const y of floors) {
      along(s, 0.03, y - 0.15, 1.5, 1.95, 0.1, M.stone);
      along(s, 0.06, y, 1.15, 1.6, 0.06, M.glass);
      along(s, 0.14, y - 0.22, 1.6, 0.12, 0.28, M.stone);
      if ((i + Math.round(y)) % 3 === 0) { along(s - 0.95, 0.08, y - 0.05, 0.55, 1.7, 0.06, M.shutter); along(s + 0.95, 0.08, y - 0.05, 0.55, 1.7, 0.06, M.shutter); }
    }
    // 底层：门或橱窗 + 遮阳篷
    if (i % 2 === 0) { along(s, 0.02, 0, 1.5, 2.5, 0.08, M.stone); along(s, 0.06, 0, 1.25, 2.3, 0.06, M.wood); }
    else { along(s, 0.02, 0.6, 1.9, 1.9, 0.08, M.stone); along(s, 0.06, 0.75, 1.6, 1.6, 0.06, M.glass); }
    if (opt.awnings !== false && (i + (opt.seed || 0)) % 2 === 0) {
      const ax = fx + t[0] * s + n[0] * 0.7, az = fz + t[1] * s + n[1] * 0.7;
      const ang = 22;
      const eRot = n[0] !== 0 ? [0, 0, -n[0] * ang] : [n[1] * ang, 0, 0];
      const W = t[0] ? 2.2 : 1.5, D = t[1] ? 2.2 : 1.5;
      pushGeo(new THREE.BoxGeometry(W, 0.05, D), FABS[(i + (opt.seed || 0)) % 3], mat4([ax, 2.95, az], eRot));
    }
  }
}


// 箱子（顶部带发光包边），可跳上
export const crate = (x: number, y: number, z: number, s = 1.3) => { box(x, y, z, s, s, s, M.crate); box(x, y + s / 2 - 0.04, z, s + 0.02, 0.08, s + 0.02, M.glowOr, false); };

// ---------- 合并静态几何 ----------
// 分区块合并：几何按（材质, 区块）分桶后合并，区块外的网格可被视锥剔除（大地图用）。
// 小地图（中央广场）整张图都在视野内，单块合并绘制调用最少。
export const level = { meshes: [] as THREE.Mesh[], aoMesh: null as THREE.Mesh | null, chunkSize: Infinity };

// ---------- 材质归并（减少绘制调用）----------
// 普通的不透明、不发光标准材质：把颜色烘焙进顶点色，金属度/粗糙度就近量化后，
// 共用同一张贴图（或都没贴图）的材质归并成一个顶点色材质。外观几乎不变，绘制调用大幅减少。
const METAL_Q = [0, 0.35, 0.7, 0.9], ROUGH_Q = [0.3, 0.45, 0.6, 0.8, 0.95];
const nearest = (v: number, list: number[]) => list.reduce((b, x) => Math.abs(x - v) < Math.abs(b - v) ? x : b, list[0]);
const unified = new Map<string, THREE.MeshStandardMaterial>();
function unifyMaterial(mat: any): { mat: any; color: THREE.Color | null; noShadow: boolean } {
  const noShadow = mat === M.floor || mat === M.far || NO_SHADOW.has(mat);
  const ok = mat.isMeshStandardMaterial && !mat.isMeshPhysicalMaterial && !mat.transparent && !(mat.alphaTest > 0)
    && mat.emissive.getHex() === 0 && (mat.envMapIntensity ?? 1) === 1 && !mat.userData.keep;
  if (!ok) return { mat, color: null, noShadow };
  const metal = nearest(mat.metalness, METAL_Q), rough = nearest(mat.roughness, ROUGH_Q);
  const ns = mat.normalMap ? Math.round(mat.normalScale.x * 10) / 10 : 0;
  const key = [mat.map ? mat.map.uuid : '-', mat.normalMap ? mat.normalMap.uuid : '-', ns, metal, rough, mat.flatShading ? 1 : 0, mat.side, noShadow ? 1 : 0].join('|');
  let u = unified.get(key);
  if (!u) {
    const o: any = { vertexColors: true, metalness: metal, roughness: rough, flatShading: !!mat.flatShading, side: mat.side };
    if (mat.map) o.map = mat.map;
    if (mat.normalMap) { o.normalMap = mat.normalMap; o.normalScale = new THREE.Vector2(ns, ns); }
    u = new THREE.MeshStandardMaterial(o); unified.set(key, u);
  }
  return { mat: u, color: mat.color.clone(), noShadow };
}
/** 顶点色乘上材质色（已有顶点色的几何，如集装箱），没有顶点色则直接刷上 */
function bakeColor(g: THREE.BufferGeometry, c: THREE.Color) {
  const a = g.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!a) return paintGeo(g, c.getHex());
  for (let i = 0; i < a.count; i++) a.setXYZ(i, a.getX(i) * c.r, a.getY(i) * c.g, a.getZ(i) * c.b);
  return g;
}
let aoTex: THREE.CanvasTexture | null = null;
/**
 * 合并静态几何（生成器版本）：每合并完一组材质就 yield 一次，分区流式加载时可以分摊到多帧里完成。
 * 开始时先把材质桶和接地阴影缓冲区取走、清空，所以执行途中别处再往桶里放几何也不会互相干扰。
 */
export function* finalizeSteps(chunkSize = Infinity): Generator<void, void, unknown> {
  level.chunkSize = chunkSize;
  const src = [...buckets]; buckets.clear();
  const aoPos = AO.pos.slice(), aoUv = AO.uv.slice(); AO.pos.length = 0; AO.uv.length = 0;
  const groups = new Map<string, { mat: any; list: any[]; noShadow: boolean }>();
  let n = 0;
  for (const [srcMat, list] of src) for (const g0 of list) {
    const u = unifyMaterial(srcMat), mat = u.mat;
    const g = u.color ? bakeColor(g0, u.color) : g0;
    let key = mat.uuid + (u.noShadow ? '|ns' : '');
    if (isFinite(chunkSize)) {
      g.computeBoundingSphere(); const bs = g.boundingSphere;
      if (bs.radius < chunkSize) key += '|' + Math.floor(bs.center.x / chunkSize) + ',' + Math.floor(bs.center.z / chunkSize);
    }
    if (!groups.has(key)) groups.set(key, { mat, list: [], noShadow: u.noShadow });
    groups.get(key)!.list.push(g);
    if (++n % 300 === 0) yield;
  }
  yield;
  for (const { mat, list, noShadow } of groups.values()) {
    const merged = mergeGeometries(list, false);
    const add = (g) => {
      const mesh = new THREE.Mesh(g, mat); mesh.castShadow = !noShadow; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; levelRoot.add(mesh); level.meshes.push(mesh);
    };
    if (merged) { add(merged); for (const g of list) g.dispose(); } else list.forEach(add);
    yield;
  }
  // 接地阴影网格（单次绘制）
  if (!aoTex) {
    const c = document.createElement('canvas'); c.width = 4; c.height = 64; const g = c.getContext('2d')!;
    const gr = g.createLinearGradient(0, 0, 0, 64); gr.addColorStop(0, 'rgba(0,0,0,0.55)'); gr.addColorStop(0.35, 'rgba(0,0,0,0.25)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 4, 64);
    aoTex = new THREE.CanvasTexture(c); aoTex.wrapS = aoTex.wrapT = THREE.ClampToEdgeWrapping;
  }
  if (aoPos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(aoPos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(aoUv, 2));
    const aoMat = new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, depthWrite: false, color: 0x2a2018, polygonOffset: true, polygonOffsetFactor: -2 });
    aoMat.userData.disposable = true;   // 每次合并单独一份：卸载时释放（贴图共用，不释放）
    const aoMesh = new THREE.Mesh(geo, aoMat);
    aoMesh.renderOrder = 1; aoMesh.matrixAutoUpdate = false; levelRoot.add(aoMesh); level.aoMesh = aoMesh;
  }
}
/** 合并静态几何（一次做完） */
export function finalizeLevel(chunkSize = Infinity) { for (const _ of finalizeSteps(chunkSize)) { /* 一次跑完 */ } }
/** 释放一棵子树：所有几何体，以及标记了 userData.disposable 的材质（disposeMap：连同贴图一起释放）。共用材质不会被释放 */
export function disposeTree(root: THREE.Object3D) {
  root.traverse((o: any) => {
    if (o.geometry) o.geometry.dispose();
    const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of ms) if (m.userData?.disposable) { if (m.userData.disposeMap && m.map) m.map.dispose(); m.dispose(); }
  });
}
/** 卸载当前地图：移除 levelRoot 下所有物体并释放几何（共享材质与贴图保留，切回时复用） */
export function clearLevel() {
  disposeTree(levelRoot);
  while (levelRoot.children.length) levelRoot.remove(levelRoot.children[0]);
  level.meshes = []; level.aoMesh = null; LV.aoRect = null;
  colliders.length = 0; buckets.clear(); AO.pos.length = 0; AO.uv.length = 0; NO_SHADOW.clear();
}
/** 统计：静态网格数（≈ 绘制调用）与三角形数 */
export function levelStats() {
  let tris = 0; for (const m of level.meshes) { const g = m.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; }
  return { meshes: level.meshes.length, tris: Math.round(tris), colliders: colliders.length };
}
