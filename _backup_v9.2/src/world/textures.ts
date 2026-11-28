// 程序化贴图：Canvas 生成颜色贴图，再由高度图推导法线贴图（不依赖任何外部素材）
import * as THREE from 'three';
import { makeNoise, mulberry32, smooth, lerp } from '../core/util';
import { MAX_ANISO } from '../core/render';
import { IS_TOUCH } from '../core/env';

export function texFromPixels(size, fill, srgb = true) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d')!; const img = g.createImageData(size, size);
  fill(img.data, size); g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = MAX_ANISO;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
export function normalFromHeight(hgt, size, strength) {
  return texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const xl = hgt[y * size + ((x - 1 + size) % size)], xr = hgt[y * size + ((x + 1) % size)];
      const yu = hgt[((y - 1 + size) % size) * size + x], yd = hgt[((y + 1) % size) * size + x];
      let nx = (xl - xr) * strength, ny = (yd - yu) * strength, nz = 1;
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const i = (y * size + x) * 4; d[i] = (nx * 0.5 + 0.5) * 255; d[i + 1] = (ny * 0.5 + 0.5) * 255; d[i + 2] = (nz * 0.5 + 0.5) * 255; d[i + 3] = 255;
    }
  }, false);
}
export const TEXSIZE = IS_TOUCH ? 256 : 512;
// 广场地砖：错缝石砖，贴图覆盖 4m×4m
export function genFloor(size) {
  const N = makeNoise(11), hgt = new Float32Array(size * size);
  const pal = [[226, 210, 182], [214, 197, 168], [232, 219, 194], [206, 190, 162], [222, 202, 170], [210, 200, 180]];
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * 4, v = y / size * 4;
      const row = Math.floor(v / 0.5), off = (row % 2) * 0.5, uu = u + off, col = Math.floor(uu);
      const fx = uu - col, fy = v / 0.5 - row;
      const e = Math.min(Math.min(fx, 1 - fx), Math.min(fy, 1 - fy) * 0.5);
      const t = smooth((e - 0.012) / 0.03);
      const id = ((col % 4) + 4) % 4 + (row % 8) * 4;
      const tc = pal[(id * 7) % pal.length], tv = 0.92 + 0.16 * ((id * 37 % 11) / 11);
      const n = N(u * 6, v * 6, 24), n2 = N(u * 40, v * 40, 160, 2);
      const k = tv * (0.86 + 0.22 * n + 0.08 * n2) * (0.82 + 0.18 * t);
      const i = (y * size + x) * 4;
      d[i] = lerp(120, tc[0] * k, t); d[i + 1] = lerp(108, tc[1] * k, t); d[i + 2] = lerp(92, tc[2] * k, t); d[i + 3] = 255;
      hgt[y * size + x] = t * 0.85 + n * 0.1 + n2 * 0.05;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 3.0) };
}
// 灰泥墙（灰度，材质颜色负责着色）覆盖 4m
export function genPlaster(size) {
  const N = makeNoise(5), hgt = new Float32Array(size * size);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const n = N(u * 5, v * 5, 5), n2 = N(u * 34, v * 34, 34, 3);
      const k = 214 + 28 * n + 14 * n2;
      const i = (y * size + x) * 4; d[i] = k; d[i + 1] = k * 0.985; d[i + 2] = k * 0.965; d[i + 3] = 255;
      hgt[y * size + x] = n * 0.5 + n2 * 0.5;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 1.6) };
}
// 石块（平台/檐口/拱门），覆盖 2m
export function genBlocks(size) {
  const N = makeNoise(9), hgt = new Float32Array(size * size);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * 2, v = y / size * 2;
      const row = Math.floor(v / 0.4), off = (row % 2) * 0.35, uu = u + off, col = Math.floor(uu / 0.7);
      const fx = uu / 0.7 - col, fy = v / 0.4 - row;
      const e = Math.min(Math.min(fx, 1 - fx) * 0.7, Math.min(fy, 1 - fy) * 0.4);
      const t = smooth((e - 0.008) / 0.025);
      const n = N(u * 8, v * 8, 16), id = (col * 13 + row * 7) & 7;
      const k = (0.88 + id * 0.02) * (0.85 + 0.25 * n) * (0.8 + 0.2 * t);
      const i = (y * size + x) * 4; const c = lerp(150, 236 * k, t);
      d[i] = c; d[i + 1] = c * 0.97; d[i + 2] = c * 0.92; d[i + 3] = 255;
      hgt[y * size + x] = t * 0.9 + n * 0.1;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 2.5) };
}
// 科幻金属面板，覆盖 2m
export function genPanel(size) {
  const N = makeNoise(21), hgt = new Float32Array(size * size);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * 2, v = y / size * 2;
      const fx = (u % 1), fy = (v % 0.5) / 0.5;
      const e = Math.min(Math.min(fx, 1 - fx), Math.min(fy, 1 - fy) * 0.5);
      let t = smooth((e - 0.006) / 0.012);
      const rx = Math.abs(fx - 0.06), ry = Math.abs(fy - 0.15), rv = Math.hypot(Math.min(rx, Math.abs(fx - 0.94)), ry * 0.5);
      const rivet = rv < 0.012 ? 1 : 0;
      const n = N(u * 10, v * 10, 20), sc = N(u * 90, v * 4, 180, 2);
      const k = (0.82 + 0.12 * n + 0.08 * sc) * (0.75 + 0.25 * t) + rivet * 0.15;
      const i = (y * size + x) * 4; const c = 230 * k;
      d[i] = c; d[i + 1] = c; d[i + 2] = c; d[i + 3] = 255;
      hgt[y * size + x] = t * 0.8 + rivet * 0.6 + sc * 0.05;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 3.0) };
}
// 陶瓦屋顶，覆盖 2m
export function genRoof(size) {
  const N = makeNoise(31), hgt = new Float32Array(size * size);
  const map = texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * 2, v = y / size * 2;
      const fx = (u / 0.25) % 1, row = Math.floor(v / 0.3), fy = (v / 0.3) % 1;
      const curve = Math.sin(fx * Math.PI), shade = 0.55 + 0.45 * curve * (0.6 + 0.4 * fy);
      const n = N(u * 6, v * 6, 12), var_ = 0.9 + 0.2 * (((Math.floor(u / 0.25) * 17 + row * 31) % 7) / 7);
      const i = (y * size + x) * 4;
      d[i] = 196 * shade * var_ * (0.9 + 0.2 * n); d[i + 1] = 98 * shade * var_ * (0.9 + 0.2 * n); d[i + 2] = 64 * shade * var_; d[i + 3] = 255;
      hgt[y * size + x] = curve * 0.7 + fy * 0.3;
    }
  });
  return { map, normal: normalFromHeight(hgt, size, 2.0) };
}
// 窗户玻璃（含窗棂）
export function genWindow(size) {
  return texFromPixels(size, (d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size, i = (y * size + x) * 4;
      const bar = Math.abs(u - 0.5) < 0.025 || Math.abs(v - 0.38) < 0.022 || u < 0.04 || u > 0.96 || v < 0.04 || v > 0.96;
      if (bar) { d[i] = 236; d[i + 1] = 232; d[i + 2] = 222; }
      else { const g = 1 - v * 0.6 + (u + v > 0.9 && u + v < 1.05 ? 0.35 : 0); d[i] = 60 * g; d[i + 1] = 100 * g; d[i + 2] = 140 * g; }
      d[i + 3] = 255;
    }
  });
}
// 条纹遮阳篷（彩色）
export function genStripes(c1, c2) {
  return texFromPixels(64, (d, s) => {
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4, c = Math.floor(x / 16) % 2 ? c1 : c2;
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
  });
}
// 粒子/枪口火焰/弹孔贴图
export function radialTex(stops, size = 128) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => gr.addColorStop(o, col)); g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
export function flashTex() {
  const s = 128, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d')!;
  g.translate(s / 2, s / 2); g.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 6; k++) {
    g.rotate(Math.PI / 3 + (k % 2) * 0.2);
    const gr = g.createLinearGradient(0, 0, 0, -s / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(120,240,255,0)');
    g.fillStyle = gr; g.beginPath(); g.moveTo(-6, 0); g.lineTo(0, -s / 2 * (k % 2 ? 0.7 : 1)); g.lineTo(6, 0); g.fill();
  }
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, 30); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(100,230,255,0)');
  g.fillStyle = gr; g.fillRect(-64, -64, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
export function cloudTex() {
  const s = 256, c = document.createElement('canvas'); c.width = s; c.height = s / 2; const g = c.getContext('2d')!; const r = mulberry32(77);
  for (let i = 0; i < 26; i++) {
    const x = s * (0.15 + 0.7 * r()), y = s / 2 * (0.45 + 0.3 * r()), rad = 18 + 34 * r();
    const gr = g.createRadialGradient(x, y - rad * 0.2, 0, x, y, rad); gr.addColorStop(0, 'rgba(255,255,255,0.95)'); gr.addColorStop(0.6, 'rgba(250,252,255,0.6)'); gr.addColorStop(1, 'rgba(235,242,252,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export const TX = { floor: genFloor(TEXSIZE), plaster: genPlaster(TEXSIZE), blocks: genBlocks(TEXSIZE), panel: genPanel(TEXSIZE), roof: genRoof(TEXSIZE) };
