// 英雄骨架（models.json 的 heroRig，17 根骨骼、多层父子关系）+ 刚性蒙皮合并 + 描边 + 第三人称武器
// 每个英雄的全部零件合并成一个 SkinnedMesh：每个顶点 100% 绑在它所在的骨骼上（刚性蒙皮，不用画权重），材质颜色烘焙成顶点色
// 一个英雄 = 装甲 1 次 + 发光件 1 次 + 描边 1 次 + 武器 1~2 次 ≈ 4~5 次绘制调用（原来的队友约 35 次）
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3 } from '../core/util';
import { MODELS, model, partGeo, plainGeo, type Part } from '../models/parts';

export interface BoneDef { p: number[]; parent: string }
interface RigSpec { name: string; height: number; eye: number; bones: Record<string, BoneDef>; parts: Part[] }
interface KitSpec { name: string; rig: string; colors: Record<string, string>; parts: Part[] }

export const RIG = MODELS.heroRig as RigSpec;
/** 骨骼名，下标 = 蒙皮用的骨骼编号；按父子关系排好序（父骨骼在前） */
export const BONES: string[] = (() => {
  const out: string[] = [], seen = new Set<string>();
  const visit = (b: string) => { if (seen.has(b)) return; seen.add(b); const p = RIG.bones[b].parent; if (p) visit(p); out.push(b); };
  Object.keys(RIG.bones).forEach(visit); return out;
})();
export const BONE_IX: Record<string, number> = {}; BONES.forEach((b, i) => { BONE_IX[b] = i; });
export const PARENT_IX = BONES.map(b => RIG.bones[b].parent ? BONE_IX[RIG.bones[b].parent] : -1);
/** 绑定姿势下各骨骼支点（模型空间）与相对父骨骼的偏移 */
export const BIND = BONES.map(b => new V3().fromArray(RIG.bones[b].p));
export const OFF = BONES.map((_, i) => PARENT_IX[i] < 0 ? BIND[i].clone() : BIND[i].clone().sub(BIND[PARENT_IX[i]]));

const GLOW = new Set(['glow', 'visor']);
const LOD_MIN = 0.03;   // 远距离低模：去掉尺寸 < 3cm 的零件

export interface HeroGeo { armor: THREE.BufferGeometry; glow: THREE.BufferGeometry; hull: THREE.BufferGeometry; armorLo: THREE.BufferGeometry; glowLo: THREE.BufferGeometry; hullLo: THREE.BufferGeometry; parts: number }
const _c = new THREE.Color(), _box = new THREE.Box3(), _sz = new V3();

/** 给一个零件几何加上顶点色 + 蒙皮属性（全部绑在 bone 上） */
function tag(g: THREE.BufferGeometry, color: string, bone: number) {
  const n = g.attributes.position.count;
  _c.set(color);
  const col = new Float32Array(n * 3), si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; si[i * 4] = bone; sw[i * 4] = 1; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  return g;
}
function merge(list: THREE.BufferGeometry[]) {
  if (!list.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)); return g; }
  return mergeGeometries(list, false) || list[0];
}
/** 描边外壳：只留位置、法线、蒙皮 */
function hullOf(list: THREE.BufferGeometry[]) {
  return merge(list.map(g => { const h = g.clone(); h.deleteAttribute('uv'); h.deleteAttribute('color'); return h; }));
}

const cache = new Map<string, HeroGeo>();
/** 英雄几何（按套件 + 玩家位颜色缓存；同一英雄的多个实例共用几何，各自有骨架） */
export function heroGeo(kitId: string, slotColor: string): HeroGeo {
  const key = kitId + '|' + slotColor;
  const hit = cache.get(key); if (hit) return hit;
  const kit = MODELS[kitId] as KitSpec;
  const parts = (RIG.parts as Part[]).concat(kit.parts);
  const A: THREE.BufferGeometry[] = [], G: THREE.BufferGeometry[] = [], Alo: THREE.BufferGeometry[] = [], Glo: THREE.BufferGeometry[] = [];
  for (const p of parts) {
    const bone = BONE_IX[p.g || 'chest'] ?? BONE_IX.chest;
    const col = p.m === 'slot' ? slotColor : (kit.colors[p.m] || '#ff00ff');
    const g = tag(plainGeo(partGeo(p, 1)), col, bone);
    g.computeBoundingBox(); g.boundingBox!.getSize(_sz);
    const big = Math.max(_sz.x, _sz.y, _sz.z) >= LOD_MIN;
    if (GLOW.has(p.m)) { G.push(g); if (big) Glo.push(g); } else { A.push(g); if (big) Alo.push(g); }
  }
  const geo: HeroGeo = { armor: merge(A), glow: merge(G), hull: hullOf(A.concat(G)), armorLo: merge(Alo), glowLo: merge(Glo), hullLo: hullOf(Alo.concat(Glo)), parts: parts.length };
  cache.set(key, geo);
  return geo;
}

// ---------------------------------------------------------------------
// 蒙皮描边：沿法线外扩的背面壳（inverted hull），补上蒙皮代码
// ---------------------------------------------------------------------
const SKIN_OUTLINE_VS = `#include <common>
#include <skinning_pars_vertex>
uniform float uW;
void main(){
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <beginnormal_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>
  vec3 p = transformed + normalize(objectNormal) * uW;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const OUTLINE_FS = `uniform vec3 uColor; void main(){ gl_FragColor = vec4(uColor, 1.0); }`;
export const skinOutlineMat = (color: number) => new THREE.ShaderMaterial({
  uniforms: { uW: { value: 0.02 }, uColor: { value: new THREE.Color(color) } }, vertexShader: SKIN_OUTLINE_VS, fragmentShader: OUTLINE_FS, side: THREE.BackSide,
});

// ---------------------------------------------------------------------
// 第三人称武器：直接从第一人称武器的 JSON 生成
// 去掉左手（lh 组）和右手 / 袖子材质的零件、去掉尺寸 < 1.5cm 的零件、低细分；转 180°（第一人称朝 -Z，角色朝 +Z）
// 每把枪只需在 models.json 补 tp.grip（右手腕）/ tp.fore（左手腕）/ tp.stock（枪托抵肩点，手枪没有）
// ---------------------------------------------------------------------
const HAND_MATS = new Set(['glove', 'pad', 'sleeve', 'armor', 'b_paint', 'b_accent']);
/** hold：shoulder = 抵肩（长枪）、hip = 腰间端着（重武器，左手握顶部提把）、pistol = 双手前伸 */
export interface TpWeapon { solid: THREE.BufferGeometry; glow: THREE.BufferGeometry | null; grip: THREE.Vector3; fore: THREE.Vector3; stock: THREE.Vector3 | null; mag: THREE.Vector3; muzzle: THREE.Vector3; hasStock: boolean; hold: 'shoulder' | 'hip' | 'pistol' }
const tpCache = new Map<string, TpWeapon>();
export function tpWeapon(modelId: string, accent: string): TpWeapon {
  const key = modelId + '|' + accent;
  const hit = tpCache.get(key); if (hit) return hit;
  const spec = model(modelId), tp = spec.tp || {}, s = tp.scale ?? 0.85;
  const M = new THREE.Matrix4().makeRotationY(Math.PI).multiply(new THREE.Matrix4().makeScale(s, s, s));
  const pt = (a?: number[]) => a ? new V3(a[0], a[1], a[2]).applyMatrix4(M) : null;
  const solid: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
  for (const p of spec.parts) {
    if (p.g === 'lh' || HAND_MATS.has(p.m)) continue;
    const g = plainGeo(partGeo(p, 1));
    g.computeBoundingBox(); g.boundingBox!.getSize(_sz);
    if (Math.max(_sz.x, _sz.y, _sz.z) < 0.015) continue;
    g.applyMatrix4(M);
    const md = MODELS.materials[p.m]; if (!md) continue;
    const isGlow = !!md.e && (md.ei ?? 1) > 0;
    const col = isGlow ? md.e! : p.m === 'accent' ? accent : md.c;   // 枪身强调色换成英雄的强调色（友方不用橙红）
    _c.set(col); const n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    (isGlow ? glow : solid).push(g);
  }
  void _box;
  const mag = pt(tp.mag) || new V3(0, -0.12 * s, 0.06 * s);
  const w: TpWeapon = {
    solid: merge(solid), glow: glow.length ? merge(glow) : null,
    grip: pt(tp.grip) || new V3(0, -0.05, -0.1), fore: pt(tp.fore) || new V3(0.03, -0.06, 0.2), stock: pt(tp.stock), mag,
    muzzle: pt(spec.muzzle) || new V3(0, 0, 0.6), hasStock: !!tp.stock,
    hold: tp.hold === 'hip' ? 'hip' : tp.stock ? 'shoulder' : 'pistol',
  };
  tpCache.set(key, w);
  return w;
}
