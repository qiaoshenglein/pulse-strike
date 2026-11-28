// 天穹升降站 C 区：反应堆冷却区（铁路桥北头 z = -340 → 反应堆围墙 z = -470，x ∈ [-56, 56]）+ B–C 连通地图「天穹 B–C 区」
// 主题小区（每 25~35m 换一种主色）：
//   C1 桥北货运站（锈红 / 黄）：货运站房 + 装卸台、两条铁轨与三节停着的货车、赫利俄斯防线
//   C2 1 号冷却塔（西，灰 + 红白顶带）/ C3 2 号冷却塔（东）：停运检修、水池已排空。塔底一圈 18 根斜柱之间可以走进塔内，
//      塔内有冷却填料块与中央立管做掩体；塔壳挡住无人机和高处的视线
//   C4 中央管廊（银 / 绿）：6.5m 高的管架顶上是检修走道（高处），南端、东北各一道楼梯；向两座冷却塔各伸出一条支管
//   C5 冷却区控制楼（白 / 黄）与变压器场；东墙上是 D 区闸门（升降站基座，关闭）
//   C6 2 号循环泵房（青绿）与水罐（白 / 蓝）；北面是反应堆围墙，墙后是反应堆厂房、排气烟囱和两座运行中的冷却塔（冒蒸汽）
import * as THREE from 'three';
import { V3, mat4, mulberry32 } from '../../core/util';
import { M } from '../materials';
import { valleyMats } from '../materials2';
import { cloudTex } from '../textures';
import { pushGeo, boxGeo, box, cyl, column, strut, stairs, railing, crate, addCollider, boundaryWalls, finalizeLevel, levelRoot } from '../level';
import { addClouds, sign } from './common';
import { addTether, BX } from './outpost';
import { buildZoneB, zoneBExtras, C_SOUTH } from './canyon';
import type { MapDef } from '../mapdef';

export const C_NORTH = -470;

let KM: any = null;
export const kmat = () => (KM ||= {
  shell: new THREE.MeshStandardMaterial({ color: 0xbab7af, roughness: 0.92, side: THREE.DoubleSide }),
  band: new THREE.MeshStandardMaterial({ color: 0xd8382f, roughness: 0.6, side: THREE.DoubleSide }),
  bandW: new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.6, side: THREE.DoubleSide }),
  basin: new THREE.MeshStandardMaterial({ color: 0x5d6268, roughness: 0.6 }),
  fill: new THREE.MeshStandardMaterial({ color: 0x6b7a86, roughness: 0.8 }),
  pipe: new THREE.MeshStandardMaterial({ color: 0xc9ced3, metalness: 0.75, roughness: 0.3 }),
  pipeG: new THREE.MeshStandardMaterial({ color: 0x3f7f5a, roughness: 0.6 }),
  rust: new THREE.MeshStandardMaterial({ color: 0x8e3a22, metalness: 0.5, roughness: 0.55 }),
  grate: new THREE.MeshStandardMaterial({ color: 0x4a5059, metalness: 0.7, roughness: 0.45 }),
  white: new THREE.MeshStandardMaterial({ color: 0xeef0f2, roughness: 0.55 }),
  blue: new THREE.MeshStandardMaterial({ color: 0x3b5f8f, roughness: 0.5 }),
  yellow: new THREE.MeshStandardMaterial({ color: 0xf2b51b, roughness: 0.55 }),
  teal: new THREE.MeshStandardMaterial({ color: 0x2f8f8a, roughness: 0.6 }),
});

/** 双曲线冷却塔：rb 底半径，h 高。playable：塔底是一圈斜柱，可以走进去（塔壳从 4.6m 开始） */
function coolingTower(cx: number, cz: number, rb: number, h: number, playable: boolean, label = '') {
  const V = valleyMats(), K = kmat();
  const y0 = playable ? 4.6 : 0.4, yt = h * 0.76, rt = rb * 0.63;
  const b = (yt - y0) / Math.sqrt((rb / rt) ** 2 - 1);
  const rAt = (y: number) => rt * Math.sqrt(1 + ((y - yt) / b) ** 2);
  const lathe = (ya: number, yb: number, mat: THREE.Material, dr = 0, n = 10) => {
    const pts: THREE.Vector2[] = [];
    for (let i = 0; i <= n; i++) { const y = ya + (yb - ya) * i / n; pts.push(new THREE.Vector2(rAt(y) + dr, y)); }
    pushGeo(new THREE.LatheGeometry(pts, 40), mat, mat4([cx, 0, cz]));
  };
  lathe(y0, h - 6, K.shell, 0, 14); lathe(h - 6, h - 4.2, K.band, 0, 2); lathe(h - 4.2, h - 2.4, K.bandW, 0, 2); lathe(h - 2.4, h, K.band, 0, 2);
  pushGeo(new THREE.LatheGeometry([new THREE.Vector2(rAt(h) + 0.35, h - 0.1), new THREE.Vector2(rAt(h) + 0.35, h + 0.5), new THREE.Vector2(rAt(h) - 0.2, h + 0.5)], 40), K.shell, mat4([cx, 0, cz]));   // 塔顶檐口
  if (label) sign(label, cx, h * 0.48, cz + rAt(h * 0.48) + 0.45, 4.2, 2.2, 0, '#d8382f');
  if (!playable) return { rAt, y0, h };
  // 塔底斜柱：18 个柱脚，每个柱脚伸出一对斜柱接到塔壳底部的环梁
  const n = 18, rf = rb + 0.5;
  for (let i = 0; i < n; i++) {
    const a = (i + 0.5) / n * Math.PI * 2, fx = cx + Math.cos(a) * rf, fz = cz + Math.sin(a) * rf;
    for (const s of [-1, 1]) { const a2 = a + s * 0.11; strut([fx, 0.2, fz], [cx + Math.cos(a2) * rb, y0 + 0.1, cz + Math.sin(a2) * rb], 0.42, V.concrete); }
    box(fx, 0, fz, 1.0, 0.35, 1.0, V.concrete, false);
    addCollider(fx - 0.42, 0, fz - 0.42, fx + 0.42, y0, fz + 0.42);
  }
  pushGeo(new THREE.LatheGeometry([new THREE.Vector2(rb + 0.3, y0 - 0.5), new THREE.Vector2(rb + 0.3, y0 + 0.3), new THREE.Vector2(rb - 0.4, y0 + 0.3), new THREE.Vector2(rb - 0.4, y0 - 0.5)], 40), V.concrete, mat4([cx, 0, cz]));   // 环梁
  // 塔壳碰撞（16 段 × 2 层，只在 4.6m 以上：挡住无人机、子弹和高处视线；塔底一圈仍然通透）
  for (const [ya, yb] of [[y0, 16], [16, yt]]) {
    const r = rAt((ya + yb) / 2);
    for (let k = 0; k < 16; k++) {
      const a0 = k / 16 * Math.PI * 2, a1 = (k + 1) / 16 * Math.PI * 2;
      const xa = cx + Math.cos(a0) * r, za = cz + Math.sin(a0) * r, xb = cx + Math.cos(a1) * r, zb = cz + Math.sin(a1) * r;
      addCollider(Math.min(xa, xb) - 0.3, ya, Math.min(za, zb) - 0.3, Math.max(xa, xb) + 0.3, yb, Math.max(za, zb) + 0.3);
    }
  }
  // 塔内：排空的水池、中央立管 + 喷淋臂、冷却填料块
  cyl(cx, 0, cz, rb - 0.6, rb - 0.6, 0.04, K.basin, 40);
  column(cx, 0, cz, 1.2, 15, V.concrete, 16);
  for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; strut([cx, 13, cz], [cx + Math.cos(a) * (rb - 2.5), 12.2, cz + Math.sin(a) * (rb - 2.5)], 0.25, K.pipe, true); }
  for (let k = 0; k < 6; k++) { const a = (k + 0.5) / 6 * Math.PI * 2; box(cx + Math.cos(a) * 7.2, 0, cz + Math.sin(a) * 7.2, 3.2, 2.3, 3.2, K.fill); }
  box(cx + 3.6, 0, cz - 3.0, 2.4, 1.1, 1.6, K.fill);   // 拆下来的填料（可跳上）
  return { rAt, y0, h };
}

/** C 区几何（合并之前的部分）。eastOpen：东墙上的 D 区闸门卷起，并且不生成墙外的远景道路（与 D 区相连时用） */
export function buildZoneC(eastOpen = false) {
  const V = valleyMats(), K = kmat(), rr = mulberry32(1203);
  const R = (a: number, b: number) => a + rr() * (b - a);

  // ---------- 地面、道路、铁轨 ----------
  pushGeo(boxGeo(420, 1, 331, 6), V.concrete, mat4([0, -0.5, C_SOUTH - 165.5]));      // z -340 → -671（反应堆区一起铺）
  box(12, 0, -357, 11.5, 0.04, 34, V.asphalt, false);                                   // 桥头 → 环路
  box(0, 0, -376, 112, 0.04, 8, V.asphalt, false);                                      // 东西向环路
  box(51, 0, -392, 9, 0.04, 24, V.asphalt, false);                                      // 环路 → D 区闸门
  for (let x = -52; x < 54; x += 6) box(x, 0, -376, 3, 0.05, 0.16, M.fabY, false);
  for (const z of [-362.5, -366.5]) {
    for (const dz of [-0.72, 0.72]) box(0, 0, z + dz, 112, 0.14, 0.08, M.darkMetal, false);
    for (let x = -55; x < 56; x += 2.4) box(x, 0, z, 0.25, 0.06, 2.3, V.timber, false);
  }

  // ---------- 通用小件 ----------
  const sandbags = (x: number, z: number, len: number, alongX: boolean, h = 1.1) => {
    box(x, 0, z, alongX ? len : 0.9, h, alongX ? 0.9 : len, V.sandbag);
    box(x, h, z, alongX ? len - 0.3 : 0.7, 0.16, alongX ? 0.7 : len - 0.3, V.sandbag, false);
  };
  const jersey = (x: number, z: number, alongX: boolean) => {
    box(x, 0, z, alongX ? 3.2 : 0.7, 0.95, alongX ? 0.7 : 3.2, V.concrete);
    box(x, 0.55, z, alongX ? 3.22 : 0.72, 0.16, alongX ? 0.72 : 3.22, V.helRed, false);
  };
  const container = (x: number, z: number, alongX: boolean, stack = 1, len = 6.1, mat: THREE.Material = V.helPanel) => {
    const w = alongX ? len : 2.44, d = alongX ? 2.44 : len;
    for (let k = 0; k < stack; k++) { box(x, k * 2.6, z, w, 2.6, d, mat, false); box(x, k * 2.6 + 1.9, z, w + 0.04, 0.35, d + 0.04, V.helRed, false); }
    addCollider(x - w / 2, 0, z - d / 2, x + w / 2, stack * 2.6, z + d / 2);
  };
  const drums = (x: number, z: number, mat: THREE.Material = V.fuelRed) => { for (const [dx, dz] of [[0, 0], [0.75, 0.2], [0.3, 0.8]]) cyl(x + dx, 0, z + dz, 0.38, 0.38, 1.15, mat, 12); addCollider(x - 0.4, 0, z - 0.4, x + 1.15, 1.15, z + 1.2); };
  const hpipe = (x0: number, x1: number, z: number, y: number, r: number, mat: THREE.Material, alongX = true) => {   // 水平管：中心高 y
    const L = Math.abs(x1 - x0), c = (x0 + x1) / 2;
    if (alongX) cyl(c, y - L / 2, z, r, r, L, mat, 14, [0, 0, 90]); else cyl(z, y - L / 2, c, r, r, L, mat, 14, [90, 0, 0]);
  };
  const groundPipe = (x0: number, x1: number, z: number, r: number, alongX = true) => {   // 地面大管（掩体）+ 管托
    hpipe(x0, x1, z, r + 0.05, r, K.pipe, alongX);
    for (let s = Math.min(x0, x1) + 1; s < Math.max(x0, x1); s += 4) alongX ? box(s, 0, z, 0.4, r * 0.8, r * 2.2, K.rust, false) : box(z, 0, s, r * 2.2, r * 0.8, 0.4, K.rust, false);
    if (alongX) addCollider(Math.min(x0, x1), 0, z - r, Math.max(x0, x1), 2 * r + 0.05, z + r); else addCollider(z - r, 0, Math.min(x0, x1), z + r, 2 * r + 0.05, Math.max(x0, x1));
  };
  const wagon = (x: number, z: number, mat: THREE.Material) => {   // 平车 + 集装箱（沿 x）
    box(x, 0.55, z, 12.4, 0.45, 2.6, M.darkMetal, false);
    for (const dx of [-4.4, 4.4]) box(x + dx, 0.1, z, 2.2, 0.5, 2.0, M.darkMetal, false);
    box(x, 1.0, z, 12.2, 2.6, 2.44, mat, false); box(x, 2.9, z, 12.24, 0.35, 2.48, V.helRed, false);
    addCollider(x - 6.2, 0, z - 1.3, x + 6.2, 3.6, z + 1.3);
  };
  const transformer = (x: number, z: number) => {
    box(x, 0, z, 3, 2.8, 2.2, V.helDark); for (const s of [-1, 0, 1]) cyl(x + s * 0.9, 2.8, z, 0.12, 0.16, 0.9, V.canopy, 8);
    for (const s of [-1, 1]) box(x + s * 1.6, 0.4, z, 0.2, 2.0, 1.8, M.darkMetal, false);
  };
  const floodlight = (x: number, z: number) => {
    column(x, 0, z, 0.18, 8, M.darkMetal, 8); box(x, 8, z, 1.8, 0.25, 0.6, M.darkMetal, false);
    for (const d of [-0.5, 0.5]) box(x + d, 7.7, z, 0.5, 0.4, 0.4, M.lamp, false);
  };

  // ---------- 南缘（深谷北岸）护栏 ----------
  for (const [x0, x1] of [[-BX, 2.8], [21.2, BX]]) {
    box((x0 + x1) / 2, 0, C_SOUTH - 0.4, x1 - x0, 1.0, 0.3, M.fabY, false);
    for (let x = x0 + 0.5; x < x1; x += 2.5) box(x, 0, C_SOUTH - 0.4, 0.15, 1.1, 0.35, M.darkMetal, false);
  }

  // ---------- C1 桥北货运站（z -340 ~ -370）----------
  box(-23, 0, -349, 18, 6.5, 9, V.barn);                                                 // 货运站房 x -32..-14
  box(-23, 6.5, -349, 18.3, 0.4, 9.3, V.barnTrim, false); box(-23, 6.9, -349, 17.6, 0.6, 8.6, V.roofTar, false);
  for (const x of [-28, -18]) { box(x, 0, -353.53, 3.6, 4.2, 0.06, V.gate, false); box(x, 4.2, -353.6, 4.0, 0.25, 0.2, V.barnTrim, false); }
  box(-23, 0, -355.5, 16, 1.1, 4, V.concrete); box(-23, 1.1, -357.4, 16.1, 0.12, 0.25, M.fabY, false);   // 装卸台（1.1m，可跳上）
  sign('冷却区货运站', -23, 5.4, -353.56, 7, 0.9, 180, '#f2ece0', 'rgba(94,63,40,1)');
  container(-44, -347, true, 2); container(-50, -356, false); container(36, -347, true, 1, 6.1, K.blue);
  wagon(-40, -362.5, V.helPanel); wagon(-16, -366.5, K.blue); wagon(32, -366.5, V.fuelRed);
  // 赫利俄斯防线（面朝桥头）
  jersey(9, -351, true); jersey(15.5, -353.5, true); sandbags(12, -358.5, 3, true); sandbags(1.5, -350, 0.9, false);
  crate(2, 0, -356); crate(2.2, 1.3, -356.1); crate(19, 0, -362); crate(-6, 0, -350); drums(-8.5, -345);
  { const x = 47, z = -347; box(x, 0, z, 6, 2.8, 3.6, V.helPanel); box(x, 2.8, z, 6.4, 0.25, 4.0, V.helRed, false); box(x - 3.02, 1.2, z, 0.04, 0.9, 2.2, M.glass, false); }   // 岗亭
  crate(46, 0, -354); crate(47.3, 0, -354.3); drums(28, -355);
  floodlight(-8, -358); floodlight(30, -358);

  // ---------- C4 中央管廊（x 1.2 ~ 6.8，z -372 ~ -462，顶面检修走道 y = 6.5）----------
  const RX0 = 1.2, RX1 = 6.8, RZ0 = -372, RZ1 = -462, RY = 6.5, RXC = (RX0 + RX1) / 2;
  for (let z = RZ0 - 0.4; z >= RZ1; z -= 7.5) { for (const x of [1.5, 6.5]) box(x, 0, z, 0.45, RY - 0.3, 0.45, K.rust); box(RXC, 3.9, z, 5.6, 0.3, 0.3, K.rust, false); }
  for (const [x, r, m] of [[2.2, 0.55, K.pipe], [3.5, 0.5, K.pipeG], [4.8, 0.5, K.pipe], [5.9, 0.35, K.pipeG]] as [number, number, THREE.Material][]) hpipe(RZ0, C_NORTH, x, 4.15 + r + 0.05, r, m, false);
  box(RXC, 6.2, (RZ0 + RZ1) / 2, 5.6, 0.3, RZ0 - RZ1, K.grate, false);
  addCollider(RX0, 4.0, RZ1, RX1, RY, RZ0);                                                // 管束 + 走道（一个碰撞体，顶面可走）
  addCollider(RX0, RY, RZ1, RX0 + 0.1, RY + 1.0, RZ0);                                     // 西侧栏杆
  addCollider(RX1 - 0.1, RY, -455, RX1, RY + 1.0, RZ0); addCollider(RX1 - 0.1, RY, RZ1, RX1, RY + 1.0, -457);   // 东侧栏杆（东北楼梯口留空）
  addCollider(RX0, RY, RZ1, RX1, RY + 1.0, RZ1 + 0.1);                                     // 北端栏杆
  addCollider(RX0, RY, RZ0 - 0.1, 3.0, RY + 1.0, RZ0); addCollider(5.0, RY, RZ0 - 0.1, RX1, RY + 1.0, RZ0);   // 南端栏杆（楼梯口留空）
  railing(RX0 + 0.05, RZ0, RX0 + 0.05, RZ1, RY, M.darkMetal); railing(RX1 - 0.05, RZ0, RX1 - 0.05, -455, RY, M.darkMetal); railing(RX1 - 0.05, -457, RX1 - 0.05, RZ1, RY, M.darkMetal);
  stairs(4, -361.6, 0, -1, 1.8, 13, 0.5, 0.8, M.darkMetal);                                // 南端楼梯（z -361.6 → -372）
  stairs(16.55, -456, -1, 0, 1.8, 13, 0.5, 0.75, M.darkMetal);                             // 东北楼梯（x 16.55 → 6.8）
  strut([2.95, 1.0, -361.6], [2.95, RY + 1.0, -372], 0.05, M.fabY, true); strut([16.55, 1.0, -455.05], [6.8, RY + 1.0, -455.05], 0.05, M.fabY, true);
  box(RXC, 0, -376, 4.6, 2.2, 3.4, K.pipeG); for (const dx of [-1.4, 0, 1.4]) cyl(RXC + dx, 2.2, -376, 0.18, 0.18, 1.8, K.pipe, 8);   // 管廊下的阀门撬
  sign('中央管廊', RX1 + 0.02, 5.0, -380, 3.2, 0.7, 90, '#ffffff', 'rgba(63,127,90,1)');
  // 支管：向西接 1 号塔、向东接 2 号塔（高 4.4 ~ 5.8m）
  hpipe(-15, RX0, -400, 5.1, 0.6, K.pipe); addCollider(-15, 4.4, -400.7, RX0, 5.8, -399.3);
  for (const x of [-4.5, -10]) { box(x, 0, -400, 0.4, 4.5, 0.4, K.rust); box(x, 4.3, -400, 0.4, 0.2, 1.6, K.rust, false); }
  hpipe(RX1, 21, -430, 5.1, 0.6, K.pipe); addCollider(RX1, 4.4, -430.7, 21, 5.8, -429.3);
  for (const x of [11.5, 16.5]) { box(x, 0, -430, 0.4, 4.5, 0.4, K.rust); box(x, 4.3, -430, 0.4, 0.2, 1.6, K.rust, false); }

  // ---------- C2 / C3 冷却塔 ----------
  coolingTower(-28, -400, 13, 44, true, 'C-1');
  coolingTower(34, -430, 13, 44, true, 'C-2');
  sign('停运检修', -28, 2.4, -386.2, 3.4, 0.7, 0, '#2a2a2a', 'rgba(242,181,27,1)');
  sign('停运检修', 34, 2.4, -416.2, 3.4, 0.7, 0, '#2a2a2a', 'rgba(242,181,27,1)');

  // ---------- 两塔之间与西侧 ----------
  groundPipe(-13, -1, -383, 0.65); groundPipe(-36, -48, -372.5, 0.6);
  box(-6, 0, -412, 4, 2.4, 3, K.pipeG); for (const dx of [-1.2, 1.2]) cyl(-6 + dx, 2.4, -412, 0.2, 0.2, 1.4, K.pipe, 8);   // 阀门站
  container(-50, -385, false); crate(-52, 0, -410); crate(-51.8, 1.3, -410.1); sandbags(-46, -400, 4, false);
  crate(-10, 0, -394); crate(-11.3, 0, -394.2); sandbags(-4, -422, 3.5, true);
  { const x = -24, z = -424; box(x, 0.4, z, 7, 2.4, 2.5, V.helDark, false); box(x - 4.1, 0.4, z, 1.6, 2.8, 2.4, V.fuelRed, false); addCollider(x - 4.9, 0, z - 1.25, x + 3.5, 3.2, z + 1.25); }   // 发电车

  // ---------- C5 控制楼、变压器场、D 区闸门（东）----------
  { const x = 40, z = -387, w = 14, d = 12, h = 8;
    box(x, 0, z, w, h, d, K.white); box(x, h, z, w + 0.3, 0.5, d + 0.3, K.yellow, false); box(x, 3.4, z, w + 0.06, 0.35, d + 0.06, K.yellow, false);
    for (const y of [1.3, 4.6]) box(x, y, z + d / 2 + 0.02, w - 2, 1.3, 0.05, M.glass, false);
    box(x - w / 2 - 0.03, 0, z, 0.06, 2.6, 2.2, V.gate, false);
    for (let k = 0; k < 3; k++) box(x - 4 + k * 4, h + 0.5, z - 2, 1.6, 1.2, 1.6, M.darkMetal, false);
    column(x + 5, h + 0.5, z + 3, 0.08, 7, M.darkMetal, 6, false); box(x + 5, h + 7.4, z + 3, 0.3, 0.3, 0.3, V.redGlow, false);
    sign('冷却区控制楼', x, 6.3, z + d / 2 + 0.06, 6, 0.9, 0, '#2a2a2a', 'rgba(242,181,27,1)');
  }
  transformer(12, -392); transformer(18, -399); transformer(12, -406);
  for (const [x, z] of [[9, -388], [21, -388], [9, -410], [21, -410]]) cyl(x, 0, z, 0.06, 0.06, 2.4, M.darkMetal, 6);
  jersey(50.5, -391.5, false); jersey(50.5, -408.5, false); sandbags(45.5, -400, 3, false); drums(52, -414);
  container(52, -428, false, 2); container(52, -452, false); crate(26, 0, -410); crate(26.2, 1.3, -410.1);
  groundPipe(-344, -372, 51, 0.55, false);
  // 东墙 + D 区闸门（关闭）
  box(57, 0, -367, 2, 6, 54, V.concrete); box(57, 0, -438, 2, 6, 64, V.concrete);   // 带碰撞：C–D 地图里东墙不再是地图边界
  for (const zc of [-367, -438]) box(55.98, 4.6, zc, 0.04, 0.4, zc === -367 ? 54 : 64, V.helRed, false);
  for (const z of [-393.4, -406.6]) box(57, 0, z, 2.6, 8.8, 1.2, V.helDark);
  if (!eastOpen) { box(56.6, 0, -400, 1.2, 7.2, 12, V.gate); box(55.96, 3.6, -400, 0.06, 0.25, 12, V.redGlow, false); sign('封闭', 55.94, 5.2, -400, 3, 0.9, -90, '#ff4030'); }
  else { box(56.6, 6.4, -400, 1.4, 0.8, 12, V.gate, false); box(55.86, 6.35, -400, 0.06, 0.1, 12, M.glowCy, false); }   // 卷起的闸门
  box(57, 7.2, -400, 2.2, 1.6, 14.4, V.helDark, false);
  sign('D 区 · 升降站基座', 55.92, 8.0, -400, 9, 1.1, -90, '#ffffff', 'rgba(216,56,47,1)');
  for (const z of [-350, -420, -460]) floodlight(54, z);

  // ---------- C6 泵房、水罐、北侧 ----------
  { const x = -8, z = -442, w = 12, d = 12, h = 7;
    box(x, 0, z, w, h, d, K.teal); box(x, h, z, w + 0.3, 0.4, d + 0.3, K.white, false);
    box(x + w / 2 + 0.03, 0, z + 1, 0.06, 3.4, 3.2, V.gate, false); box(x, 0, z + d / 2 + 0.03, 3, 3.2, 0.06, V.gate, false);
    for (const dz of [-3.5, 3.5]) box(x - w / 2 - 0.03, 3.8, z + dz, 0.05, 1.2, 2.4, M.glass, false);
    sign('2 号循环泵房', x, 5.3, z + d / 2 + 0.06, 5.4, 0.9, 0, '#ffffff', 'rgba(47,143,138,1)');
    hpipe(x + w / 2, RX0, z - 3, 3.2, 0.45, K.pipeG);
  }
  for (const [x, z, r, h] of [[-47, -436, 4.5, 9], [-47, -455, 4, 8]]) {
    column(x, 0, z, r, h, K.white, 20); pushGeo(new THREE.ConeGeometry(r + 0.1, 1.4, 20), K.white, mat4([x, h + 0.7, z]));
    cyl(x, h * 0.62, z, r + 0.04, r + 0.04, 0.6, K.blue, 20);
  }
  sign('冷却水罐', -42.4, 5.2, -436, 3, 0.7, 90, '#ffffff', 'rgba(59,95,143,1)');
  { const x = -24, z = -462; box(x, 0, z, 8, 3, 2.6, V.helDark); box(x, 3, z, 8.2, 0.2, 2.8, V.helRed, false); }   // 发电机组
  for (const x of [-36, -38.6]) { cyl(x, 1.1 - 0.5, -462, 1.1, 1.1, 1.0, V.timber, 14, [0, 0, 90]); addCollider(x - 0.5, 0, -463.1, x + 0.5, 2.2, -460.9); }   // 电缆盘
  crate(22, 0, -464); crate(23.3, 0, -464.3); crate(22.4, 1.3, -464.1); container(40, -462, true); sandbags(30, -452, 4, true);
  jersey(-16, -455, true); jersey(14, -446, false); drums(-30, -446, K.blue);
  floodlight(-40, -420); floodlight(-16, -466); floodlight(30, -466);

  // ---------- 补充掩体（掩体距离热力图里 > 8m 的空地）----------
  container(-4, -459, true); crate(-11, 0, -464); crate(-12.3, 0, -463.8); crate(-52, 0, -466); crate(-50.7, 0, -466.2);   // 北侧
  container(-27, -439, true, 1, 6.1, K.blue);                                                                             // 泵房与水罐之间
  crate(-53, 0, -422); crate(-53, 0, -402); crate(-53.2, 1.3, -402.1); crate(-53, 0, -344); crate(-51.7, 0, -344.2);    // 西侧
  container(26, -384, false); crate(22, 0, -394); crate(22.2, 1.3, -394.1);                                              // 变压器场与控制楼之间
  container(42, -411, true); crate(46, 0, -448); crate(47.3, 0, -448.3);                                                 // 控制楼与 2 号塔之间、2 号塔东北
  sandbags(29, -359.5, 3, true); crate(7, 0, -355.5);                                                                     // 桥头东侧
  // ---------- 反应堆围墙（北）与墙后厂区（远景）----------
  box(0, 0, C_NORTH - 1.5, 2 * BX + 6, 9, 3, V.helPanel, false); box(0, 6.8, C_NORTH + 0.02, 2 * BX + 6, 0.45, 0.06, V.helRed, false);
  box(0, 9, C_NORTH - 1.5, 2 * BX + 6.4, 0.4, 3.4, V.helDark, false);
  sign('赫利俄斯 · 白港第二能源站', -28, 7.9, C_NORTH + 0.06, 12, 1.2, 0, '#ffffff', 'rgba(44,48,56,1)');
  box(6, 0, -520, 56, 24, 36, K.white); box(6, 18, -520, 56.3, 1.2, 36.3, K.blue, false);
  pushGeo(new THREE.SphereGeometry(18, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2), K.white, mat4([6, 24, -520]));
  for (let k = 0; k < 6; k++) box(-18 + k * 9.6, 6, -501.95, 5, 8, 0.1, M.glass, false);
  box(56, 0, -508, 30, 16, 26, K.blue); box(56, 16, -508, 30.4, 0.6, 26.4, K.white, false);
  { const x = -30, z = -500; column(x, 0, z, 3.6, 78, K.white, 20, false); for (const y of [60, 68, 74]) cyl(x, y, z, 3.65, 3.65, 3, K.band, 20); box(x, 78, z, 1, 1, 1, V.redGlow, false); }
  for (const [x, z] of [[-6, -495], [22, -495]]) { column(x, 0, z, 1.5, 9, K.white, 12, false); }
  coolingTower(-92, -515, 22, 70, false, 'C-3');
  coolingTower(84, -535, 22, 70, false, 'C-4');
  // 西侧山体（边界外）
  box(-75.3, 0, -405, 38, 28, 136, V.rock, false);
  for (let z = -344; z > C_NORTH; z -= R(6, 9)) { const r = R(5, 8); pushGeo(new THREE.IcosahedronGeometry(r, 0), V.rock, mat4([-BX - 0.6 - r * 0.78, R(3, 24), z], [0, R(0, 90), 0], [1, R(1.2, 1.8), 1])); }
  for (let z = -346; z > C_NORTH; z -= R(8, 12)) { const x = -BX - R(4, 16), sc = R(1.0, 1.5); cyl(x, 28, z, 0.2 * sc, 0.3 * sc, 2.2 * sc, V.timber, 6); for (let k = 0; k < 3; k++) pushGeo(new THREE.ConeGeometry((2.4 - k * 0.6) * sc, (3.2 - k * 0.5) * sc, 7), k % 2 ? V.pine2 : V.pine, mat4([x, 28 + (2.6 + k * 1.7) * sc, z], [0, R(0, 60), 0])); }
  if (!eastOpen) {   // 东墙外：通往 D 区的道路与灯塔（远景）
    box(105, 0, -400, 96, 0.04, 10, V.asphalt, false);
    for (const x of [72, 96, 120]) for (const s of [-1, 1]) floodlight(x, -400 + s * 9);
  }
}

/** C 区合并之后的部分：天穹缆绳、云、两座运行中冷却塔的蒸汽。withTether=false：缆绳由 D 区生成（近处模式） */
export function zoneCExtras(withTether = true, withClouds = true) {
  const V = valleyMats();
  const animTether = withTether ? addTether() : (_dt: number) => {};
  const animClouds = withClouds ? addClouds(12, 0xffffff, 0.85, 90, 150) : (_dt: number) => {};
  const tex = cloudTex();
  const puffs: { s: THREE.Sprite; x: number; z: number; y0: number; t: number }[] = [];
  for (const [x, z, y0] of [[-92, -515, 70], [84, -535, 70]]) for (let k = 0; k < 7; k++) {
    const sm = new THREE.SpriteMaterial({ map: tex, color: 0xf4f6f8, transparent: true, depthWrite: false, opacity: 0 }); sm.userData.disposable = true;
    const s = new THREE.Sprite(sm);
    levelRoot.add(s); puffs.push({ s, x, z, y0, t: k / 7 });
  }
  return (dt: number, now: number) => {
    const t = now * 0.001;
    animTether(dt); animClouds(dt);
    for (const p of puffs) {
      p.t += dt * 0.045; if (p.t > 1) p.t -= 1;
      const k = p.t, sc = 26 + k * 70;
      p.s.position.set(p.x + k * 45, p.y0 + 6 + k * 70, p.z + k * 10); p.s.scale.set(sc, sc * 0.7, 1);
      (p.s.material as THREE.SpriteMaterial).opacity = Math.min(1, k * 6) * (1 - k) * 0.85;
    }
    V.redGlow.emissiveIntensity = Math.sin(t * 3.2) > 0.2 ? 4 : 0.8;
  };
}

/** 遭遇战地图「天穹 B–C 区」：峡谷公路 + 铁路桥（上下两层都能走）+ 反应堆冷却区 */
export function buildSkywayBC(): MapDef {
  const B = buildZoneB(true, true);
  buildZoneC();
  boundaryWalls(BX, 195, 40, -275);   // z ∈ [-470, -80]
  finalizeLevel(80);
  zoneBExtras(B.LIFT);
  const anim = zoneCExtras();
  return {
    id: 'skywayBC', name: '天穹 B–C 区',
    playerStart: new V3(2, 0, -86), playerYaw: 0,
    bounds: { x: BX, z: 195, cz: -275 }, airAlt: [6, 14],
    groundSpawns: [], airSpawns: [], waypoints: [],
    spawnDist: [28, 62], hunt: true,
    pickups: [[-10, -96], [-14, -132], [14, -170], [-3.5, -206], [26, -236], [12, -296], [-8, -360], [44, -360], [-28, -400], [20, -420], [-36, -446], [40, -455]],
    waves: [
      { roster: ['guard', 'guard', 'drone', 'guard', 'crawler', 'crawler', 'guard'], maxActive: 4 },
      { roster: ['guard', 'shield', 'rocket', 'drone', 'guard', 'medic', 'mortar', 'guard', 'drone'], maxActive: 5 },
      { roster: ['shield', 'rocket', 'guard', 'crawler', 'crawler', 'crawler', 'phantom', 'drone', 'mortar', 'guard', 'medic', 'guard', 'rocket'], maxActive: 6 },
      { roster: ['shield', 'rocket', 'mortar', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'medic', 'shield', 'rocket', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'shield', 'guard'], maxActive: 7 },
      { roster: ['rocket', 'shield', 'mortar', 'rocket', 'guard', 'phantom', 'medic', 'crawler', 'crawler', 'crawler', 'drone', 'shield', 'rocket', 'mortar', 'guard', 'phantom', 'drone', 'shield', 'medic', 'guard'], maxActive: 7 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x3a72c8, skyHor: 0xd4e2ee, skyBot: 0x9aa39a, sunDir: [0.5, 0.58, 0.55], sunColor: 0xfff0d8, sunInt: 3.0, sunGlow: [1.0, 0.85, 0.6],
      hemiSky: 0xc4dcff, hemiGround: 0x8a8a82, hemiInt: 0.6, envGround: 0x8a8a82, envInt: 0.65,
      fog: 0xc6d6e2, fogNear: 80, fogFar: 420, exposure: 1.05, bloom: 0.45, aurora: 0, stars: 0, shadowSize: 42, shadowFollow: true,
    },
    menuCam: { center: new V3(4, 8, -400), radius: 60, height: 34 },
    animate(dt: number, now: number) { anim(dt, now); },
  };
}
