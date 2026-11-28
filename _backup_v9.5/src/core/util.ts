// 通用工具：数学、随机数、噪声、矩阵、DOM 查询
import * as THREE from 'three';

export const V3 = THREE.Vector3;
export type Vec3 = THREE.Vector3;
export const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const damp = (a: number, b: number, k: number, dt: number) => lerp(a, b, 1 - Math.exp(-k * dt));   // 与帧率无关的平滑
export const smooth = (t: number) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
export const DEG = Math.PI / 180;
export const _Y = new THREE.Vector3(0, 1, 0);
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function mulberry32(a: number) {
  return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
export const rand = mulberry32(20261125);

// 可平铺的值噪声（程序化贴图用）
export function makeNoise(seed: number) {
  const r = mulberry32(seed), perm = new Uint8Array(512), val = new Float32Array(256);
  const p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  for (let i = 0; i < 256; i++) val[i] = r();
  const h = (i: number, j: number, per: number) => val[perm[(perm[((i % per) + per) % per] + ((j % per) + per) % per) & 511]];
  const n = (x: number, y: number, per: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = h(xi, yi, per), b = h(xi + 1, yi, per), c = h(xi, yi + 1, per), d = h(xi + 1, yi + 1, per);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  };
  return (x: number, y: number, per: number, oct = 4) => { let s = 0, a = 0.5, f = 1, t = 0; for (let o = 0; o < oct; o++) { s += n(x * f, y * f, per * f) * a; t += a; a *= 0.5; f *= 2; } return s / t; };
}

const _e = new THREE.Euler(), _q = new THREE.Quaternion();
/** 由位置 / 欧拉角（度，XYZ 顺序）/ 缩放生成矩阵 */
export function mat4(p: number[], e: number[] = [0, 0, 0], s: number[] = [1, 1, 1]) {
  _e.set(e[0] * DEG, e[1] * DEG, e[2] * DEG, 'XYZ'); _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(new THREE.Vector3(p[0], p[1], p[2]), _q, new THREE.Vector3(s[0], s[1], s[2]));
}

/** 阻尼弹簧：x'' = -k·x - c·x'（后坐、受击晃动等） */
export interface Spring { x: number; v: number }
export const spring = (): Spring => ({ x: 0, v: 0 });
export function stepSpring(s: Spring, k: number, c: number, dt: number) { s.v += (-k * s.x - c * s.v) * dt; s.x += s.v * dt; }
