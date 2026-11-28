// 地图：落日港口（集装箱码头，可活动区域约 156m × 96m）
// 布局（北 = -Z）：北侧仓库带 → 集装箱堆场（4 排，中间一条主干道）→ 岸桥作业区 → 码头岸线（南侧是海与停靠的货轮）
// 西侧：办公楼 + 油罐区 + 围栏；东侧：海。两处楼梯可登上集装箱顶部（狙击位）。
import * as THREE from 'three';
import { V3, mat4, mulberry32 } from '../../core/util';
import { M } from '../materials';
import { harborMats } from '../materials2';
import { pushGeo, boxGeo, box, cbox, cyl, column, strut, stairs, building, prismGeo, addCollider, boundaryWalls, finalizeLevel, levelRoot, LV } from '../level';
import { addClouds, farMountains, sign } from './common';
import type { MapDef } from '../mapdef';

const CONTAINER_COLORS = [0xb5362c, 0x2f5f9e, 0x2f7d55, 0xe08a1e, 0x8e9aa3, 0xe9e4d8, 0x1f8a8f, 0x7b3f8c, 0xc9a227, 0x9c2f27, 0x3c4e78];
const QUAY_Z = 44, BX = 78, BZ = 52;

export function buildHarbor(): MapDef {
  LV.aoBound = 90;
  const H = harborMats(), rr = mulberry32(2026);
  const pick = <T,>(a: T[]) => a[Math.floor(rr() * a.length)];
  const darker = (c: number, k = 0.7) => { const col = new THREE.Color(c).multiplyScalar(k); return col.getHex(); };

  // ---------- 地面与岸线 ----------
  pushGeo(boxGeo(251, 1, 120, 6), H.concrete, mat4([-44.5, -0.5, QUAY_Z - 60]));   // 东缘止于东岸壁 x≈81（原来伸到 x=90，悬在海面上）
  pushGeo(boxGeo(3, 1, 120, 6), H.concrete, mat4([BX + 1.5, -0.5, QUAY_Z - 60]));
  box(0, -1.7, QUAY_Z + 0.3, 2 * BX + 6, 1.7, 0.6, H.seaWall, false);           // 南侧岸壁
  box(BX + 3.3, -1.7, QUAY_Z - 50, 0.6, 1.7, 100, H.seaWall, false);           // 东侧岸壁
  box(0, 0, QUAY_Z - 0.25, 2 * BX, 0.02, 0.35, H.yellow, false);               // 岸线黄边
  box(BX + 2.6, 0, QUAY_Z - 50, 0.35, 0.02, 100, H.yellow, false);
  for (let x = -BX + 4; x < BX; x += 8) {                                       // 系缆桩 + 护舷
    column(x, 0, QUAY_Z - 0.9, 0.32, 0.75, M.darkMetal, 12); cyl(x, 0.72, QUAY_Z - 0.9, 0.42, 0.32, 0.12, M.darkMetal, 12);
    box(x, -1.3, QUAY_Z + 0.75, 1.4, 1.0, 0.5, H.rubber, false);
  }
  // 细节：系缆桩的缆绳（纯视觉，从桩顶垂到水面附近，两段折线模拟缆绳自重下垂；不带碰撞）
  const moorRope = (x: number, z: number, dir: number) => {
    strut([x, 0.95, z], [x + dir * 0.85, 0.3, z + 0.35], 0.022, H.rubber, true);
    strut([x + dir * 0.85, 0.3, z + 0.35], [x + dir * 1.7, -1.05, z + 0.6], 0.022, H.rubber, true);
  };
  for (let x = -BX + 8; x < BX; x += 16) moorRope(x, QUAY_Z - 0.9, x >= 0 ? 1 : -1);
  // 海面（独立网格，法线贴图滚动）
  const water = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200), H.water);
  water.rotation.x = -Math.PI / 2; water.position.set(0, -1.25, 0); water.receiveShadow = true; levelRoot.add(water);
  // 边界：隐形墙 + 海面区域整块挡住（导航也会避开）
  boundaryWalls(BX, BZ);
  addCollider(-BX - 2, 0, QUAY_Z, BX + 4, 40, BZ + 4);

  // ---------- 路面标线 ----------
  for (let x = -70; x < 70; x += 6) box(x, 0, -10.5, 3, 0.012, 0.18, H.white, false);           // 主干道中线
  for (const z of [-16.3, -4.7]) box(0, 0, z, 150, 0.012, 0.14, H.yellow, false);               // 主干道边线
  for (const z of [28, 42]) box(0, 0, z, 2 * BX, 0.06, 0.35, H.rail, false);                    // 岸桥轨道
  for (let x = -60; x <= 60; x += 30) for (let k = 0; k < 6; k++) box(x - 2.5 + k, 0, -10.5, 0.5, 0.012, 3.6, H.white, false);   // 斑马线

  // ---------- 集装箱堆场 ----------
  // 4 排（每排 2 列深），8 个箱区；每列 1~3 层，一列一个碰撞体
  const BANDS = [-30, -19, -2, 9], XS = [-58, -42, -26, -10, 6, 22, 38, 54], L = 12.2, HC = 2.6, W = 2.44;
  const skip = new Set(['-10,-2', '54,9', '-58,-30']);     // 留出空地
  const force2 = new Set(['-26,-19', '38,-2']);             // 这两个箱区固定 2 层（有楼梯上去）
  const container = (x: number, y: number, z: number, len: number, color: number, alongX = true) => {
    const w = alongX ? len : W, d = alongX ? W : len;
    cbox(x, y, z, w, HC, d, H.container, color, false);
    // 箱门端（深一点）+ 四角立柱
    if (alongX) cbox(x + len / 2 - 0.04, y + 0.05, z, 0.1, HC - 0.1, W - 0.12, H.container, darker(color), false);
    else cbox(x, y + 0.05, z + len / 2 - 0.04, W - 0.12, HC - 0.1, 0.1, H.container, darker(color), false);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(x + sx * (w / 2 - 0.07), y, z + sz * (d / 2 - 0.07), 0.15, HC, 0.15, M.darkMetal, false);
  };
  for (const bz of BANDS) for (const bx of XS) {
    const key = bx + ',' + bz; if (skip.has(key)) continue;
    for (const dz of [-W / 2, W / 2]) {
      const z = bz + dz;
      const h = force2.has(key) ? 2 : 1 + Math.floor(rr() * 2.99);
      for (let k = 0; k < h; k++) container(bx, k * HC, z, L, pick(CONTAINER_COLORS));
      addCollider(bx - L / 2, 0, z - W / 2, bx + L / 2, h * HC, z + W / 2);
    }
  }
  // 登顶楼梯（主干道一侧），台阶 0.4m
  // 斜扶手：沿楼梯外侧从地面升到箱顶
  const stairRail = (x0: number, z: number, x1: number, top: number) => {
    strut([x0, 1.0, z], [x1, top + 1.0, z], 0.05, H.yellow, true); strut([x0, 0.5, z], [x1, top + 0.5, z], 0.035, H.yellow, true);
    for (let i = 0; i <= 6; i++) { const t = i / 6; cyl(x0 + (x1 - x0) * t, top * t, z, 0.04, 0.04, 1.0, H.yellow, 6); }
  };
  stairs(-32.3, -15.6, 1, 0, 1.6, 13, 0.4, 0.7, M.darkMetal); stairRail(-32.3, -14.85, -23.2, 5.2);
  stairs(32.3, -5.3, 1, 0, 1.6, 13, 0.4, 0.7, M.darkMetal); stairRail(32.3, -6.05, 41.4, 5.2);
  // 岸桥作业区的散箱（掩体）
  for (const [x, z, n, along] of [[-60, 22, 1, 1], [30, 24, 2, 1], [-14, 34, 1, 0], [52, 36, 1, 1], [-48, 36, 2, 0], [12, 20, 1, 1], [66, 24, 1, 0],
    [-8, 18, 1, 1], [6, 25, 1, 0],                  // 出生点两侧掩体（原出生点 8m 内没有任何 >1.6m 的遮挡）
    [46, 22, 2, 1], [58, 30, 1, 0],                 // 东南岸桥区空地（原来 >8m 无掩体的大红区）
    [-44, 13.6, 1, 1], [30, 13.6, 1, 1],            // 堆场南沿 z≈13 的 150m 东西向长视线
    [-4, 38.5, 1, 1], [64, 38.5, 1, 1]] as number[][]) {   // 码头岸线 z≈38 的长视线
    const len = 6.06;
    for (let k = 0; k < n; k++) container(x, k * HC, z, len, pick(CONTAINER_COLORS), !!along);
    const w = along ? len : W, d = along ? W : len; addCollider(x - w / 2, 0, z - d / 2, x + w / 2, n * HC, z + d / 2);
  }
  // 堆场东西向巷道的错位挡箱（10 尺箱，沿 Z 放、3.4m 深）：两两错位，把 150m 长视线切成 ≤60m 的段，单侧保留 ≈2.7m 通道
  for (const [x, z] of [[-30, 2.14], [-22, 4.86], [34, 2.14], [42, 4.86], [-8, -25.86], [2, -23.14], [40, -25.86], [50, -23.14]] as number[][]) {
    const len = 3.4; container(x, 0, z, len, pick(CONTAINER_COLORS), false);
    addCollider(x - W / 2, 0, z - len / 2, x + W / 2, HC, z + len / 2);
  }
  // 仓库前装卸通道 z≈-34 的木箱堆（两侧都有南北向箱缝可绕，也可跳上 1.1m 装卸平台）
  for (const x of [-12, 40]) box(x, 0, -34, 2.4, 2.2, 3.0, M.crate);
  // 集卡（车头 + 挂车 + 车上的箱子）
  const truck = (x: number, z: number, color: number, dir = 1) => {
    box(x + dir * 7.2, 0.5, z, 2.6, 2.6, 2.5, H.craneW); box(x + dir * 7.2, 2.2, z, 2.7, 0.6, 2.55, H.hull, false);
    box(x + dir * 8.4, 1.6, z, 0.1, 0.9, 2.1, M.glass, false);
    box(x, 0.9, z, 12.4, 0.35, 2.5, M.darkMetal);
    for (const wx of [-4.5, -3.2, 4.2, 7.2]) for (const sz of [-1, 1]) cyl(x + wx * dir, 0.5, z + sz * 1.1, 0.5, 0.5, 0.4, H.rubber, 12, [90, 0, 0]);
    container(x, 1.25, z, 12.2, color);
    addCollider(x - 6.2 + Math.min(0, dir * 8.5), 0, z - 1.3, x + 6.2 + Math.max(0, dir * 8.5), 3.85, z + 1.3);
  };
  truck(-8, -12.8, 0x2f5f9e, 1); truck(40, -8.3, 0xb5362c, -1); truck(-36, 35, 0xe08a1e, 1); truck(16, 33, 0x2f7d55, -1);

  // ---------- 岸桥（STS 吊机）×2 ----------
  const crane = (cx: number, label: string) => {
    const LZ = 28, WZ = 42, TOP = 30, BOOM = 31;
    for (const lx of [cx - 8, cx + 8]) for (const lz of [LZ, WZ]) {
      box(lx, 0, lz, 1.4, TOP, 1.4, H.craneR);
      box(lx, 0, lz, 2.6, 1.2, 3.2, M.darkMetal);                                    // 行走台车
    }
    for (const lz of [LZ, WZ]) { box(cx, 13, lz, 17.4, 1.6, 1.4, H.craneR, false); box(cx, TOP - 1.5, lz, 17.4, 1.5, 1.4, H.craneR, false); }
    for (const lx of [cx - 8, cx + 8]) { box(lx, 13, (LZ + WZ) / 2, 1.4, 1.6, WZ - LZ, H.craneR, false); strut([lx, 14.6, LZ], [lx, TOP - 1.5, WZ], 0.45, H.craneR); }
    // 吊臂：两根主梁 + 横撑，从陆侧后伸 18m 伸到海上 30m
    for (const bx of [cx - 2.2, cx + 2.2]) box(bx, BOOM, 53 - 22, 1.0, 1.8, 66, H.craneR, false);
    for (let z = 2; z < 64; z += 6) box(cx, BOOM + 0.6, z, 4.4, 0.5, 0.5, H.craneR, false);
    box(cx, TOP, (LZ + WZ) / 2, 17.4, 1.2, 16, H.craneR, false);
    // A 字塔架 + 前后拉索
    const apex: number[] = [cx, 46, 35];
    for (const lx of [cx - 8, cx + 8]) { strut([lx, TOP, LZ], apex, 0.7, H.craneR); strut([lx, TOP, WZ], apex, 0.7, H.craneR); }
    for (const bx of [cx - 2.2, cx + 2.2]) { strut(apex, [bx, BOOM + 0.9, 62], 0.12, M.darkMetal, true); strut(apex, [bx, BOOM + 0.9, 3], 0.12, M.darkMetal, true); strut(apex, [bx, BOOM + 0.9, 48], 0.1, M.darkMetal, true); }
    // 机房 + 司机室 + 小车 + 吊具
    box(cx, BOOM + 0.9, 8, 8, 4.5, 9, H.craneW, false); box(cx, BOOM + 3.5, 8, 8.4, 0.4, 9.4, H.craneR, false);
    box(cx, BOOM - 3.2, 50, 3.2, 3.0, 3.4, H.craneW, false); box(cx, BOOM - 2.5, 51.8, 3.0, 1.6, 0.1, M.glass, false);
    box(cx, BOOM - 1.0, 56, 5.2, 1.2, 4, M.darkMetal, false);
    for (const sx of [-1.6, 1.6]) for (const sz of [-1.2, 1.2]) strut([cx + sx, BOOM - 1.0, 56 + sz], [cx + sx * 1.2, 18, 56 + sz * 0.6], 0.04, M.darkMetal, true);
    box(cx, 17.2, 56, 12.4, 0.8, 2.6, H.yellow, false);
    sign(label, cx, 24, LZ - 0.75, 9, 4, 180, '#ffffff');
    sign(label, cx, 24, WZ + 0.75, 9, 4, 0, '#ffffff');
  };
  crane(-36, 'PS-01'); crane(10, 'PS-02');

  // ---------- 停靠货轮（码头南侧，纯景观）----------
  {
    const x0 = -62, x1 = 18, z0 = 47.5, z1 = 61.5, zc = (z0 + z1) / 2;
    box((x0 + x1) / 2, -4, zc, x1 - x0, 11.5, z1 - z0, H.hull, false);
    box((x0 + x1) / 2, -2.2, zc, x1 - x0 + 0.1, 1.4, z1 - z0 + 0.1, H.hullRed, false);
    box(x1 + 2.5, -4, zc, 9, 11.5, 9, H.hull, false, [0, 45, 0]);                  // 船艏（旋转方块做成尖头）
    box((x0 + x1) / 2, 7.5, zc, x1 - x0, 0.3, z1 - z0 + 0.3, H.white, false);
    // 甲板集装箱
    for (let x = -40; x <= 8; x += 6.4) for (let k = 0; k < 5; k++) {
      const h = 1 + Math.floor(rr() * 3);
      for (let j = 0; j < h; j++) cbox(x, 7.8 + j * HC, z0 + 1.6 + k * W, 6.06, HC, W, H.container, pick(CONTAINER_COLORS), false);
    }
    // 船楼 + 驾驶台 + 烟囱
    box(-52, 7.8, zc, 9, 12, 12, H.white, false);
    for (let y = 9.5; y < 19; y += 2.6) box(-52, y, zc - 6.05, 8.4, 1.1, 0.1, M.glass, false);
    box(-52, 19.8, zc, 9.6, 2.6, 15, H.white, false); box(-52, 20.5, zc - 7.55, 9.2, 1.2, 0.1, M.glass, false);
    box(-58.5, 19.8, zc, 3.6, 7, 4, H.hull, false); box(-58.5, 24.2, zc, 3.7, 1.2, 4.1, H.hullRed, false);
    sign('PULSE STAR', -14, 3.6, z0 - 0.08, 22, 3.2, 180, '#f2f2ee');
  }

  // ---------- 北侧仓库 ----------
  const shed = (cx: number, w: number, label: string) => {
    const cz = -45, d = 14, h = 11;
    box(cx, 0, cz, w, h, d, H.wall);
    box(cx, h - 0.6, cz, w + 0.4, 0.6, d + 0.4, H.craneW, false);
    pushGeo(prismGeo(w + 0.8, d / 2 + 0.4, 2.2), H.roofM, mat4([cx, h, cz]));
    const doors = Math.floor(w / 13);
    for (let i = 0; i < doors; i++) {
      const dx = cx - (doors - 1) * 6.5 + i * 13;
      box(dx, 0, cz + d / 2 + 0.06, 6.2, 6.2, 0.12, H.door, false);
      box(dx, 6.2, cz + d / 2 + 0.1, 6.8, 0.4, 0.2, H.yellow, false);
    }
    box(cx, 0, cz + d / 2 + 1.25, w, 1.1, 2.4, H.concrete);                        // 装卸平台（可跳上）
    box(cx, 8.2, cz + d / 2 + 0.05, w - 2, 0.6, 0.1, M.glowOr, false);
    sign(label, cx, 9.3, cz + d / 2 + 0.12, 5, 2.2, 0, '#1d2e45', '#f2b51b');
  };
  shed(-55, 42, 'A1'); shed(-8, 44, 'A2'); shed(50, 56, 'A3');   // A3 向东延伸到 x=78，吃掉东北角 16×14m 的死角口袋
  // 仓库之间两条死胡同（x≈-32 宽 4m、x≈18 宽 8m，深 14m）用空箱封口
  container(-32, 0, -39.3, 6.06, 0x8e9aa3); addCollider(-35.03, 0, -40.52, -28.97, HC, -38.08);
  container(18, 0, -39.3, 12.2, 0x3c4e78); addCollider(11.9, 0, -40.52, 24.1, HC, -38.08);

  // ---------- 西侧：办公楼 + 油罐区 + 围栏 ----------
  building(-70, -8, 12, 22, 12, M.plasterC, 'e', { roof: false, awnings: false });
  box(-70, 12.6, -8, 4, 3, 4, M.darkMetal, false); strut([-70, 15.6, -8], [-70, 22, -8], 0.08, M.darkMetal, true);
  for (const [x, z] of [[-67, 18], [-67, 31]]) {
    column(x, 0, z, 4.6, 9, H.tank, 28); cyl(x, 9, z, 0.6, 4.7, 1.4, H.tank, 28); cyl(x, 2.6, z, 4.65, 4.65, 0.5, H.hullRed, 28);
    strut([x + 4.6, 0, z], [x + 4.6, 9.4, z], 0.06, M.darkMetal); strut([x + 4.9, 0, z], [x + 4.9, 9.4, z], 0.06, M.darkMetal);
  }
  box(-67, 0, 24.5, 13, 0.9, 0.5, H.seaWall);
  strut([-62, 2.2, 18], [-62, 2.2, 31], 0.25, H.rail, true); strut([-62, 2.2, 24], [-52, 2.2, 24], 0.25, H.rail, true);
  for (const z of [18, 24, 31]) box(-62, 0, z, 0.3, 2.2, 0.3, M.darkMetal);
  // 围栏（西侧边界）
  for (let z = -50; z < QUAY_Z; z += 3) {
    pushGeo(new THREE.PlaneGeometry(3, 2.8), H.fence, mat4([-BX + 0.3, 1.4, z + 1.5], [0, 90, 0]));
    cyl(-BX + 0.3, 0, z, 0.06, 0.06, 3, M.darkMetal, 6);
  }

  // ---------- 灯塔（照明）----------
  for (const [x, z] of [[-50, -11], [14, -11], [-18, 18], [46, 18], [-62, 6], [64, -24]]) {
    column(x, 0, z, 0.35, 20, M.darkMetal, 10); box(x, 20, z, 3, 0.4, 1.4, M.darkMetal, false);
    for (const dx of [-1, 0, 1]) box(x + dx, 19.4, z, 0.8, 0.6, 0.6, M.lamp, false);
  }

  // ---------- 远景：城市天际线、丘陵、防波堤灯塔、远洋船 ----------
  // 城市天际线：推远到雾里，用偏暗的冷色剪影，不抢前景
  for (let i = 0; i < 22; i++) {
    const x = -190 + i * 18 + rr() * 8, z = -150 - rr() * 80, w = 12 + rr() * 12, h = 25 + rr() * 60;
    box(x, 0, z, w, h, w, [H.skyline, H.skyline2][i % 2], false);
    for (let y = 6; y < h - 3; y += 5) box(x, y, z, w + 0.05, 0.5, w + 0.05, M.glass, false);
  }
  farMountains(7, 260, 320, M.far, 50, 90, 70, 120, 2.6);
  box(150, -1.5, 110, 14, 2.5, 90, H.seaWall, false, [0, 35, 0]);
  column(170, 0, 140, 2.2, 22, H.white, 16, false); cyl(170, 8, 140, 2.25, 2.25, 3, H.hullRed, 16); cyl(170, 22, 140, 1.4, 1.4, 2.4, M.lamp, 12);
  for (const [x, z, s] of [[-120, 260, 1], [90, 300, 1.4], [260, 200, 0.8]]) { box(x, -2, z, 70 * s, 10 * s, 12 * s, H.hull, false); box(x - 25 * s, 8 * s, z, 10 * s, 8 * s, 10 * s, H.white, false); }

  finalizeLevel(80);

  // 灯塔灯光（独立发光体，闪烁）
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.1, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 4.5, 2.5), fog: false }));
  beacon.position.set(170, 25, 140); levelRoot.add(beacon);
  const animClouds = addClouds(16, 0xffc6a0, 0.85, 50, 110);

  return {
    id: 'harbor', name: '落日港口',
    playerStart: new V3(0, 0, 22), playerYaw: Math.PI / 2,   // 开局面朝西：岸桥、货轮和海面同时入画
    bounds: { x: BX, z: BZ }, airAlt: [4.5, 11],
    groundSpawns: [], airSpawns: [], waypoints: [],   // 由导航栅格自动生成
    spawnDist: [28, 62], hunt: true,
    pickups: [[-60, -10], [60, -10], [40, 28], [-20, -35], [30, -35], [-70, 10]],
    waves: [
      { roster: ['guard', 'guard', 'drone', 'crawler', 'crawler', 'guard', 'guard'], maxActive: 4 },
      { roster: ['guard', 'shield', 'mortar', 'drone', 'guard', 'rocket', 'medic', 'guard', 'drone', 'shield'], maxActive: 5 },
      { roster: ['guard', 'mortar', 'crawler', 'crawler', 'crawler', 'shield', 'rocket', 'phantom', 'drone', 'guard', 'medic', 'shield', 'drone', 'guard'], maxActive: 6 },
      { roster: ['shield', 'mortar', 'rocket', 'guard', 'crawler', 'crawler', 'drone', 'medic', 'phantom', 'shield', 'crawler', 'crawler', 'mortar', 'guard', 'rocket', 'drone', 'phantom', 'shield', 'guard'], maxActive: 7 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x2a3d78, skyHor: 0xffa565, skyBot: 0x5a4a52, sunDir: [-0.55, 0.3, 0.78], sunColor: 0xffb27a, sunInt: 2.7, sunGlow: [1.5, 0.75, 0.4],
      hemiSky: 0x9a92bc, hemiGround: 0xc08a64, hemiInt: 0.78, envGround: 0x7a6250, envInt: 0.62,
      fog: 0xe9a07a, fogNear: 60, fogFar: 330, exposure: 1.1, bloom: 0.5, aurora: 0, stars: 0, shadowSize: 42, shadowFollow: true,
    },
    menuCam: { center: new V3(-10, 8, 20), radius: 46, height: 22 },
    animate(dt: number, now: number) {
      const t = now * 0.001;
      H.water.normalMap!.offset.set(t * 0.012, t * 0.007);
      (beacon.material as THREE.MeshBasicMaterial).color.setScalar(Math.sin(t * 2.2) > 0.6 ? 6 : 0.3);
      animClouds(dt);
    },
  };
}
