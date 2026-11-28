// 大地图用的程序化贴图与材质（按需生成并缓存：切换地图时不重复生成）
import * as THREE from 'three';
import { makeNoise, smooth, mulberry32 } from '../core/util';
import { texFromPixels, normalFromHeight, TEXSIZE } from './textures';
import { std, NS } from './materials';
import { TEXSCALE, NO_SHADOW } from './level';

type TexPair = { map: THREE.Texture; normal: THREE.Texture };
// 混凝土地坪（覆盖 4m）：大块色斑 + 细颗粒 + 伸缩缝 + 油渍
function genConcrete(size: number): TexPair {
  const N = makeNoise(41), r = mulberry32(7), hgt = new Float32Array(size * size);
  const stains = Array.from({ length: 6 }, () => [r(), r(), 0.03 + r() * 0.08, 0.5 + r() * 0.4]);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const n = N(u * 4, v * 4, 4), n2 = N(u * 40, v * 40, 40, 2), n3 = N(u * 13, v * 13, 13, 3);
      const e = Math.min(u, 1 - u, v, 1 - v), joint = smooth((e - 0.002) / 0.006);
      let k = (0.78 + 0.16 * n + 0.08 * n2 + 0.05 * n3) * (0.72 + 0.28 * joint);
      for (const [sx, sy, sr, sa] of stains) { let dx = Math.abs(u - sx); dx = Math.min(dx, 1 - dx); let dy = Math.abs(v - sy); dy = Math.min(dy, 1 - dy); const dd = Math.hypot(dx, dy) / sr; if (dd < 1) k *= 1 - (1 - dd * dd) * 0.25 * sa * (0.6 + 0.4 * n2); }
      const i = (y * size + x) * 4, c = 186 * k;
      d[i] = c; d[i + 1] = c * 0.985; d[i + 2] = c * 0.96; d[i + 3] = 255;
      hgt[y * size + x] = joint * 0.6 + n2 * 0.25 + n3 * 0.15;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 2.0) };
}
// 瓦楞钢板（覆盖 2.4m，灰度，颜色由顶点色/材质色决定）：竖向波纹 + 锈迹 + 污渍
function genCorrugated(size: number): TexPair {
  const N = makeNoise(53), hgt = new Float32Array(size * size);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const ridge = 0.5 + 0.5 * Math.sin(u * Math.PI * 2 * 9);
      const n = N(u * 6, v * 6, 6), rust = Math.max(0, N(u * 9 + 3, v * 9, 9, 3) - 0.58) * 2.4;
      const streak = Math.max(0, N(u * 30, v * 2, 30, 2) - 0.55) * 1.2 * (1 - v);
      const k = (0.74 + 0.2 * ridge + 0.1 * n - streak * 0.25) * (1 - rust * 0.35);
      const i = (y * size + x) * 4;
      d[i] = 236 * k * (1 + rust * 0.25); d[i + 1] = 236 * k * (1 - rust * 0.12); d[i + 2] = 236 * k * (1 - rust * 0.3); d[i + 3] = 255;
      hgt[y * size + x] = ridge;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 1.6) };
}
// 积雪（覆盖 6m）：低频起伏 + 风吹纹理 + 冰晶闪点
function genSnow(size: number): TexPair {
  const N = makeNoise(61), r = mulberry32(3), hgt = new Float32Array(size * size);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const n = N(u * 3, v * 3, 3), n2 = N(u * 22, v * 7, 22, 3), n3 = N(u * 60, v * 60, 60, 1);
      const k = 0.86 + 0.08 * n + 0.05 * n2 + 0.03 * n3;
      const sparkle = r() > 0.9985 ? 0.12 : 0;
      const i = (y * size + x) * 4;
      d[i] = 236 * k + sparkle * 255; d[i + 1] = 242 * k + sparkle * 255; d[i + 2] = 255 * Math.min(1, k + 0.04); d[i + 3] = 255;
      hgt[y * size + x] = n * 0.6 + n2 * 0.4;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 1.2) };
}
// 岩石（覆盖 3m）：高对比噪声 + 裂纹
function genRock(size: number): TexPair {
  const N = makeNoise(71), hgt = new Float32Array(size * size);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const n = N(u * 5, v * 5, 5, 5), crack = Math.abs(N(u * 8, v * 8, 8, 2) - 0.5) < 0.02 ? 0.6 : 1;
      const k = (0.55 + 0.5 * n) * crack;
      const i = (y * size + x) * 4;
      d[i] = 150 * k; d[i + 1] = 156 * k; d[i + 2] = 168 * k; d[i + 3] = 255;
      hgt[y * size + x] = n * crack;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 3.5) };
}
// 水面法线（覆盖 8m，可平铺）
function genWaterNormal(size: number) {
  const N = makeNoise(83), hgt = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    hgt[y * size + x] = N(u * 4, v * 4, 4, 4) * 0.7 + N(u * 11, v * 11, 11, 2) * 0.3;
  }
  return normalFromHeight(hgt, size, 4.0);
}
// 铁丝网（透明裁切）
function genFence() {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(200,205,210,1)'; g.lineWidth = 2.2;
  for (let k = -s; k < s * 2; k += 16) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k + s, s); g.stroke(); g.beginPath(); g.moveTo(k + s, 0); g.lineTo(k, s); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; return t;
}
/** 文字贴图（仓库编号、码头标识） */
export function textTex(text: string, fg = '#ffffff', bg = 'rgba(0,0,0,0)', w = 256, h = 128, font = 'bold 96px Rajdhani, sans-serif') {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d')!;
  g.fillStyle = bg; g.fillRect(0, 0, w, h); g.fillStyle = fg; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 4);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

let harbor: ReturnType<typeof makeHarbor> | null = null;
function makeHarbor() {
  const con = genConcrete(TEXSIZE), cor = genCorrugated(TEXSIZE);
  const water = genWaterNormal(TEXSIZE);
  const fenceTex = genFence(); fenceTex.repeat.set(1, 1);
  const H = {
    concrete: std({ map: con.map, normalMap: con.normal, normalScale: NS(0.7), roughness: 0.9 }),
    asphalt:  std({ map: con.map, normalMap: con.normal, normalScale: NS(0.5), color: 0x5a5c62, roughness: 0.93 }),
    container: std({ map: cor.map, normalMap: cor.normal, normalScale: NS(1.0), vertexColors: true, metalness: 0.35, roughness: 0.55 }),
    wall:     std({ map: cor.map, normalMap: cor.normal, normalScale: NS(1.0), color: 0x8a9aa8, metalness: 0.45, roughness: 0.5 }),
    roofM:    std({ map: cor.map, normalMap: cor.normal, normalScale: NS(1.0), color: 0x5d6670, metalness: 0.5, roughness: 0.5 }),
    door:     std({ map: cor.map, normalMap: cor.normal, normalScale: NS(1.2), color: 0x3d4a58, metalness: 0.4, roughness: 0.55 }),
    craneR:   std({ color: 0xe0421f, metalness: 0.3, roughness: 0.45 }),
    craneW:   std({ color: 0xeceff1, metalness: 0.2, roughness: 0.45 }),
    hull:     std({ color: 0x3a6a8c, metalness: 0.4, roughness: 0.55 }),   // 提亮：原 0x1d2e45 在黄昏背光下与敌人深色躯干几乎同亮度
    hullRed:  std({ color: 0x8e2620, metalness: 0.3, roughness: 0.6 }),
    yellow:   std({ color: 0xf2b51b, roughness: 0.6 }),
    white:    std({ color: 0xf2f2ee, roughness: 0.7 }),
    rail:     std({ color: 0x5c6168, metalness: 0.85, roughness: 0.35 }),
    tank:     std({ color: 0xdfe3e6, metalness: 0.25, roughness: 0.4 }),
    fence:    std({ map: fenceTex, color: 0xc8ccd0, metalness: 0.6, roughness: 0.4, transparent: false, alphaTest: 0.5, side: THREE.DoubleSide }),
    rubber:   std({ color: 0x1b1c1f, roughness: 0.95 }),
    water:    new THREE.MeshStandardMaterial({ color: 0x163f4f, metalness: 0.05, roughness: 0.07, normalMap: water, normalScale: NS(0.45), envMapIntensity: 1.25 }),
    seaWall:  std({ map: con.map, normalMap: con.normal, normalScale: NS(0.9), color: 0x9a948a, roughness: 0.95 }),
    skyline:  std({ color: 0x6d6a80, roughness: 0.9 }),
    skyline2: std({ color: 0x585a70, roughness: 0.9 }),
  };
  // 铁丝网透明度来自贴图 alpha：Canvas 默认背景透明，alphaTest 裁掉空白
  water.repeat.set(70, 70); water.wrapS = water.wrapT = THREE.RepeatWrapping;
  TEXSCALE.set(H.concrete, 6); TEXSCALE.set(H.asphalt, 6); TEXSCALE.set(H.container, 2.4); TEXSCALE.set(H.wall, 2.4); TEXSCALE.set(H.roofM, 2.4);
  TEXSCALE.set(H.door, 1.6); TEXSCALE.set(H.fence, 1.6); TEXSCALE.set(H.seaWall, 4);
  return H;
}
export const harborMats = () => (harbor ||= makeHarbor());

let arctic: ReturnType<typeof makeArctic> | null = null;
function makeArctic() {
  const snow = genSnow(TEXSIZE), rock = genRock(TEXSIZE), cor = genCorrugated(TEXSIZE);
  const A = {
    snow:     std({ map: snow.map, normalMap: snow.normal, normalScale: NS(0.6), roughness: 0.78, color: 0xffffff }),
    track:    std({ map: snow.map, normalMap: snow.normal, normalScale: NS(1.0), roughness: 0.85, color: 0xb8c4d6 }),
    rock:     std({ map: rock.map, normalMap: rock.normal, normalScale: NS(1.1), roughness: 0.92, color: 0x8a93a3, flatShading: true }),
    snowCap:  std({ map: snow.map, roughness: 0.8, color: 0xf4f8ff, flatShading: true }),
    hangar:   std({ map: cor.map, normalMap: cor.normal, normalScale: NS(1.0), color: 0x6f7c8c, metalness: 0.5, roughness: 0.48, side: THREE.DoubleSide }),
    hangarRoof: std({ map: cor.map, normalMap: cor.normal, normalScale: NS(1.0), color: 0x6f7c8c, metalness: 0.5, roughness: 0.48, side: THREE.DoubleSide }),
    hangarIn: std({ color: 0x3a434e, metalness: 0.5, roughness: 0.55 }),
    panelW:   std({ color: 0xe8edf2, metalness: 0.15, roughness: 0.5 }),
    orangeA:  std({ color: 0xf06a1c, metalness: 0.2, roughness: 0.5 }),
    cabin:    std({ map: cor.map, normalMap: cor.normal, normalScale: NS(0.8), vertexColors: true, metalness: 0.25, roughness: 0.55 }),
    dome:     std({ color: 0xdfe6ee, metalness: 0.2, roughness: 0.35, flatShading: true }),
    domeRib:  std({ color: 0x46505c, metalness: 0.6, roughness: 0.4 }),
    steel:    std({ color: 0x7c8692, metalness: 0.85, roughness: 0.32 }),
    ice:      new THREE.MeshPhysicalMaterial({ color: 0xbfe6ff, metalness: 0, roughness: 0.12, transmission: 0, clearcoat: 0.6, flatShading: true }),
    warm:     std({ color: 0x2a1606, emissive: 0xffb46a, emissiveIntensity: 3.2 }),
    window:   std({ color: 0x1a1206, emissive: 0xffc98a, emissiveIntensity: 1.6 }),
    red:      std({ color: 0x300404, emissive: 0xff2a1a, emissiveIntensity: 4 }),
    cyanGlow: std({ color: 0x062a30, emissive: 0x58f3ff, emissiveIntensity: 3.4 }),
    farSnow:  std({ color: 0xc6d2e6, roughness: 1, flatShading: true }),
  };
  TEXSCALE.set(A.snow, 6); TEXSCALE.set(A.track, 6); TEXSCALE.set(A.rock, 3); TEXSCALE.set(A.hangar, 2.4); TEXSCALE.set(A.hangarRoof, 2.4); TEXSCALE.set(A.cabin, 2.4);
  return A;
}
export const arcticMats = () => {
  arctic ||= makeArctic();
  NO_SHADOW.add(arctic.hangarRoof);   // 机库拱顶不投影：让黄昏低角度光照进机库内部（风格化处理）
  NO_SHADOW.add(arctic.farSnow);
  return arctic;
};
