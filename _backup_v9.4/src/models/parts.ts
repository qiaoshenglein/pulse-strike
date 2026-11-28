// 模型构建：把 models.json 里的零件化描述生成为 three.js 网格（武器持枪模型 / 敌人与炮台的可动骨架）
// models.json 与离线预览器（tools/model_preview.py）共用同一份数据。
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3, mat4 } from '../core/util';
import { flashTex } from '../world/textures';
import MODELS_JSON from '../data/models.json';

export interface Part { t: 'rb' | 'bx' | 'cy' | 'sp' | 'tor' | 'limb'; m: string; g?: string; s?: number[]; r?: number; p?: number[]; e?: number[]; a?: number[]; b?: number[] }
export interface MatDef { c: string; m: number; r: number; e?: string; ei?: number; o?: number; cc?: number }
export interface ModelSpec { name: string; parts: Part[]; muzzle?: number[]; pivots?: Record<string, number[]>; parents?: Record<string, string>; hip?: number[]; rot?: number[]; ads?: number[]; adsRot?: number[]; [k: string]: any }
export const MODELS = MODELS_JSON as unknown as { vmFov: number; materials: Record<string, MatDef>; [k: string]: any };
export const model = (id: string) => MODELS[id] as ModelSpec;

export function makeVmMat(def: MatDef) {
  const o: any = { color: new THREE.Color(def.c), metalness: def.m, roughness: def.r };
  if (def.e) Object.assign(o, { emissive: new THREE.Color(def.e), emissiveIntensity: def.ei });
  if (def.o) Object.assign(o, { transparent: true, opacity: def.o, depthWrite: false });
  return def.cc ? new THREE.MeshPhysicalMaterial({ ...o, clearcoat: def.cc, clearcoatRoughness: 0.3 }) : new THREE.MeshStandardMaterial(o);
}

const _Yax = new V3(0, 1, 0);
/** 单个零件的几何体；lod=1 时降低细分（用于场景中多次出现的敌人） */
export function partGeo(p: Part, lod = 0): THREE.BufferGeometry {
  const SEG = lod ? { rb: 2, cy: 14, sp: [12, 8], tor: [8, 20], cap: 10 } : { rb: 3, cy: 24, sp: [18, 12], tor: [10, 32], cap: 14 };
  if (p.t === 'limb') {
    const a = new V3(p.a![0], p.a![1], p.a![2]), b = new V3(p.b![0], p.b![1], p.b![2]), dir = b.clone().sub(a), L = dir.length();
    const g = new THREE.CapsuleGeometry(p.r!, L, lod ? 3 : 4, SEG.cap);
    const q = new THREE.Quaternion().setFromUnitVectors(_Yax, dir.normalize());
    g.applyMatrix4(new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), q, new V3(1, 1, 1)));
    return g;
  }
  const s = p.s!;
  let g: THREE.BufferGeometry;
  if (p.t === 'rb') { const r = Math.min(p.r || 0.01, Math.min(s[0], s[1], s[2]) / 2 - 1e-4); g = new RoundedBoxGeometry(s[0], s[1], s[2], SEG.rb, r); }
  else if (p.t === 'bx') g = new THREE.BoxGeometry(s[0], s[1], s[2]);
  else if (p.t === 'cy') g = new THREE.CylinderGeometry(s[0], s[1], s[2], SEG.cy);
  else if (p.t === 'sp') g = new THREE.SphereGeometry(s[0], SEG.sp[0], SEG.sp[1]);
  else g = new THREE.TorusGeometry(s[0], s[1], SEG.tor[0], SEG.tor[1]);
  g.applyMatrix4(mat4(p.p!, p.e || [0, 0, 0]));
  return g;
}
/** 统一属性（只保留 position/normal/uv）并去索引，便于合并 */
export function plainGeo(g: THREE.BufferGeometry) {
  const out = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(out.attributes)) if (!['position', 'normal', 'uv'].includes(k)) out.deleteAttribute(k);
  return out;
}

// ---------------------------------------------------------------------
// 持枪模型：层级 root(基础位姿) -> kick(握把支点，后坐翻转) -> inner -> main / mag / lhand / pump / spin（转管，绕 spinAxis 的 z 轴旋转）
// ---------------------------------------------------------------------
export interface WeaponModel {
  root: THREE.Group; kick: THREE.Group; inner: THREE.Group; main: THREE.Group; mag: THREE.Group; lhand: THREE.Group; pump: THREE.Group; spin: THREE.Group;
  mats: Record<string, any>; flash: THREE.Sprite; side: THREE.Mesh; spec: ModelSpec;
}
export function buildWeaponModel(spec: ModelSpec): WeaponModel {
  const mats: Record<string, any> = {}; for (const k in MODELS.materials) mats[k] = makeVmMat(MODELS.materials[k]);
  const PIV = new V3(0, -0.1, 0.1);
  const root = new THREE.Group(), kick = new THREE.Group(), inner = new THREE.Group();
  const main = new THREE.Group(), mag = new THREE.Group(), lhand = new THREE.Group(), pump = new THREE.Group(), spin = new THREE.Group();
  kick.position.copy(PIV); inner.position.copy(PIV).negate(); root.add(kick); kick.add(inner); inner.add(main, mag, lhand, pump, spin);
  const sa = spec.spinAxis || [0, 0, 0]; spin.position.set(sa[0], sa[1], sa[2]);   // 转管组：原点放在枪管轴线上
  const target: Record<string, THREE.Group> = { main, mag, lh: lhand, pump, spin };
  const groups: Record<string, THREE.BufferGeometry[]> = {};
  for (const p of spec.parts) { const g = plainGeo(partGeo(p)); if (p.g === 'spin') g.translate(-sa[0], -sa[1], -sa[2]); (groups[(p.g || 'main') + '|' + p.m] ||= []).push(g); }
  for (const key in groups) {
    const [grp, m] = key.split('|'); const merged = mergeGeometries(groups[key], false);
    for (const g of merged ? [merged] : groups[key]) {
      const mesh = new THREE.Mesh(g, mats[m]);
      if (m === 'glass') mesh.renderOrder = 2; else { mesh.castShadow = true; mesh.receiveShadow = true; }   // 手与枪之间的接触阴影
      (target[grp] || main).add(mesh);
    }
  }
  // 枪口火焰：十字星形精灵 + 侧向光片
  const mz = spec.muzzle!;
  const fMat = new THREE.SpriteMaterial({ map: flashTex(), color: new THREE.Color(3, 5, 6), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
  const flash = new THREE.Sprite(fMat); flash.position.set(mz[0], mz[1], mz[2] - 0.03); flash.visible = false; inner.add(flash);
  const side = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.28), new THREE.MeshBasicMaterial({ map: fMat.map, color: new THREE.Color(2.5, 4.5, 6), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, side: THREE.DoubleSide }));
  side.rotation.set(Math.PI / 2, 0, 0); side.position.set(mz[0], mz[1], mz[2] - 0.14); side.visible = false; inner.add(side);
  return { root, kick, inner, main, mag, lhand, pump, spin, mats, flash, side, spec };
}

// ---------------------------------------------------------------------
// 可动骨架（敌人 / 炮台）：按 g 分组，每组几何原点移到关节支点；组内按材质合并
// solidColors 非空时把这些材质烘焙成顶点色合并成一个 'solid' 材质（触屏设备减少绘制调用）
// ---------------------------------------------------------------------
/**
 * 部件 gk 的父部件（'' = 挂在根节点）。优先读 models.json 里模型自己的 parents（多层层级），
 * 没写的模型沿用代码里给的 fallback（敌人的 EnemyType.hierarchy）。英雄骨架见 heroes/rig.ts（读 heroRig.bones）。
 */
export function rigParent(spec: ModelSpec, gk: string, fallback: Record<string, string> = {}) {
  return spec.parents?.[gk] ?? fallback[gk] ?? '';
}
/** 按父子关系排序部件名：父部件总在子部件前面（多层层级时逐层挂接用） */
export function rigOrder(names: string[], parentOf: (n: string) => string) {
  const out: string[] = [], seen = new Set<string>();
  const visit = (n: string) => { if (seen.has(n)) return; seen.add(n); const p = parentOf(n); if (p && names.includes(p)) visit(p); out.push(n); };
  names.forEach(visit); return out;
}
export interface RigGeos { geos: Record<string, Record<string, THREE.BufferGeometry>>; hull: Record<string, THREE.BufferGeometry>; pivots: Record<string, THREE.Vector3> }
export function buildRigGeos(spec: ModelSpec, lod = 1, solidColors: Record<string, number> | null = null): RigGeos {
  const pivots: Record<string, THREE.Vector3> = {};
  for (const k in spec.pivots || {}) { const v = spec.pivots![k]; pivots[k] = new V3(v[0], v[1], v[2]); }
  const grp: Record<string, Record<string, THREE.BufferGeometry[]>> = {};
  for (const part of spec.parts) {
    const gk = part.g || 'body'; const pv = pivots[gk] || (pivots[gk] = new V3());
    const g = plainGeo(partGeo(part, lod)); g.translate(-pv.x, -pv.y, -pv.z);
    let key = part.m;
    if (solidColors && solidColors[part.m] !== undefined) {
      key = 'solid'; const c = new THREE.Color(solidColors[part.m]), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    }
    ((grp[gk] ||= {})[key] ||= []).push(g);
  }
  const geos: RigGeos['geos'] = {}, hull: RigGeos['hull'] = {};
  for (const gk in grp) {
    geos[gk] = {}; const all: THREE.BufferGeometry[] = [];
    for (const mk in grp[gk]) {
      geos[gk][mk] = mergeGeometries(grp[gk][mk], false)!;
      const h = geos[gk][mk].clone(); for (const k of Object.keys(h.attributes)) if (k !== 'position' && k !== 'normal') h.deleteAttribute(k); all.push(h);
    }
    hull[gk] = mergeGeometries(all, false)!;   // 描边用：同组所有材质合成一个外壳
  }
  return { geos, hull, pivots };
}

// 描边：沿法线外扩的背面壳（inverted hull）；宽度随距离调整，远处也能保持约 1.5 像素
export const OUTLINE_VS = `uniform float uW; void main(){ vec3 p = position + normalize(normal) * uW; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`;
export const OUTLINE_FS = `uniform vec3 uColor; void main(){ gl_FragColor = vec4(uColor, 1.0); }`;
export const outlineMat = (color: number) => new THREE.ShaderMaterial({
  uniforms: { uW: { value: 0.02 }, uColor: { value: new THREE.Color(color) } }, vertexShader: OUTLINE_VS, fragmentShader: OUTLINE_FS, side: THREE.BackSide,
});
