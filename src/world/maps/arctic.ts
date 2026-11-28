// 地图：北境研究站（雪原科考基地，可活动区域约 140m × 140m，蓝调黄昏 + 极光 + 降雪）
// 布局（北 = -Z）：中央拱顶机库（两端开口，内有两侧高架走道）→ 西北穹顶实验舱群（管廊相连）
// 东北雷达塔（可登顶）→ 西南板房营地（板房顶部可走）→ 东南油料库 → 东侧直升机坪；外围岩壁环绕
import * as THREE from 'three';
import { V3, mat4, mulberry32, DEG } from '../../core/util';
import { M } from '../materials';
import { arcticMats } from '../materials2';
import { pushGeo, boxGeo, box, cbox, cyl, column, strut, stairs, railing, platform, addCollider, boundaryWalls, finalizeLevel, levelRoot, LV } from '../level';
import { addClouds, farMountains, sign, snowfall } from './common';
import type { MapDef } from '../mapdef';

const B = 70;

export function buildArctic(): MapDef {
  LV.aoBound = 75;
  const A = arcticMats(), rr = mulberry32(1987);
  const dyn: THREE.Object3D[] = [];
  const addDyn = <T extends THREE.Object3D>(o: T) => { levelRoot.add(o); dyn.push(o); return o; };

  // ---------- 地面、压实雪道 ----------
  pushGeo(boxGeo(520, 1, 520, 6), A.snow, mat4([0, -0.5, 0]));
  for (const [x, z, w, d] of [[0, 32, 7, 36], [0, -36, 7, 32], [-34, 0, 38, 6], [36, 0, 42, 6], [-36, 30, 6, 26], [38, 32, 6, 24]] as number[][]) box(x, 0, z, w, 0.015, d, A.track, false);
  boundaryWalls(B, B);

  // ---------- 细节:冰柱(纯视觉,挂在屋檐/管道下方,不带碰撞)----------
  const icicle = (x: number, y: number, z: number, len: number, r = 0.05) => {
    pushGeo(new THREE.ConeGeometry(r, len, 6), A.snowCap, mat4([x, y - len / 2, z], [180, 0, 0]));
  };
  const icicleRow = (x0: number, z0: number, x1: number, z1: number, y: number, n: number, seedOff = 0) => {
    for (let i = 0; i <= n; i++) {
      const t = i / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
      icicle(x, y, z, 0.25 + ((i + seedOff) % 3) * 0.12, 0.035 + ((i + seedOff) % 2) * 0.012);
    }
  };

  // ---------- 外围岩壁（视觉边界）+ 场内岩石掩体 ----------
  const rock = (x: number, z: number, r: number, sy = 0.7, collide = false) => {
    const geo = new THREE.IcosahedronGeometry(r, 1);
    const yaw = rr() * 360, tilt = (rr() - 0.5) * 20;
    const sz = 1 + rr() * 0.25;
    pushGeo(geo, A.rock, mat4([x, r * sy * 0.35, z], [tilt, yaw, tilt * 0.5], [1, sy, sz]));
    pushGeo(new THREE.IcosahedronGeometry(r, 1), A.snowCap, mat4([x, r * sy * 0.35 + r * sy * 0.32, z], [tilt, yaw, tilt * 0.5], [0.94, sy * 0.55, sz * 0.94]));
    if (collide) { const k = r * 0.78; addCollider(x - k, 0, z - k, x + k, r * sy * 1.1, z + k); }
  };
  for (let i = 0; i < 46; i++) {
    // 岩石内缘保持在边界墙外（不会出现能走进去的岩石）
    const a = i / 46 * Math.PI * 2, size = 9 + rr() * 12, r = B + 3 + size * 1.35 + rr() * 8;
    rock(Math.cos(a) * r, Math.sin(a) * r, size, 0.9 + rr() * 0.8);
  }
  for (const [x, z, r] of [[-12, 46, 2.2], [14, 50, 1.8], [-58, 2, 2.6], [22, -26, 2.0], [-20, -8, 1.7], [56, -18, 2.4], [-6, -58, 2.2], [30, 58, 2.0], [-30, 10, 1.6], [24, 18, 1.8],
    // 补充：东北雪原（雷达塔下方）、南侧出生区、西缘、各条贯穿全图的长视线上
    [30, -48, 2.4], [12, -40, 2.0], [44, -22, 2.2], [8, -58, 1.8], [20, -56, 2.0], [32, -55, 1.8], [52, -36, 1.8], [62, -30, 2.0],
    [-30, 56, 2.2], [-44, 52, 1.8], [-16, 62, 2.0], [26, 52, 2.0], [19, 30, 2.0], [6, 36, 2.2], [-8, 23, 1.8],
    [-62, -14, 2.2], [-62, 12, 2.0], [30, -12, 1.6], [27, -4, 1.8], [62, 24, 1.8]] as number[][]) rock(x, z, r, 0.75, true);

  // ---------- 中央机库（两端开口的拱顶机库，x ±15，z ±20）----------
  {
    const HW = 15, HL = 20, WALL = 8;
    for (const sx of [-1, 1]) {
      box(sx * (HW + 0.5), 0, 0, 1, WALL, 2 * HL, A.hangar);
      for (let z = -HL; z <= HL; z += 5) box(sx * (HW + 1.1), 0, z, 0.6, WALL + 0.4, 0.6, A.steel, false);   // 外侧立柱
      for (let z = -HL + 5; z < HL; z += 10) box(sx * (HW - 0.02), 3.2, z, 0.06, 1.2, 3.4, A.window, false);   // 侧窗（暖光）
    }
    // 拱顶：半圆柱（先绕 X 轴转 90° 让轴线沿 Z，再压扁 Y）
    const arch = new THREE.CylinderGeometry(HW + 1, HW + 1, 2 * HL + 1, 28, 1, true, Math.PI / 2, Math.PI);
    arch.rotateX(Math.PI / 2);
    pushGeo(arch, A.hangarRoof, mat4([0, WALL, 0], [0, 0, 0], [1, 0.5, 1]));
    for (let z = -HL; z <= HL; z += 5) {
      const rib = new THREE.TorusGeometry(HW + 1.05, 0.22, 6, 24, Math.PI);
      pushGeo(rib, A.steel, mat4([0, WALL, z], [0, 0, 0], [1, 0.5, 1]));
    }
    // 两端门框（橙白警示条）
    for (const sz of [-1, 1]) {
      for (const sx of [-1, 1]) box(sx * (HW - 0.4), 0, sz * HL, 0.8, WALL, 0.8, A.orangeA);
      box(0, WALL - 0.6, sz * HL, 2 * HW, 0.6, 0.8, A.orangeA, false);
      box(0, WALL, sz * HL, 2 * HW * 0.86, 2.6, 0.5, A.hangar, false);   // 山墙横板（挂标牌）
      for (let x = -HW + 1; x < HW; x += 2) box(x, WALL - 0.6, sz * (HL + 0.42), 1, 0.6, 0.05, A.panelW, false);
      sign('HANGAR B-7', 0, WALL + 1.3, sz * (HL + 0.27), 10, 2, sz < 0 ? 180 : 0, '#ffffff');
    }
    // 机库两端屋檐下的冰柱,增加寒带气氛细节
    for (const sz of [-1, 1]) icicleRow(-HW + 0.6, sz * (HL + 0.3), HW - 0.6, sz * (HL + 0.3), WALL - 0.5, 10, sz < 0 ? 0 : 1);
    for (const sx of [-1, 1]) icicleRow(sx * (HW + 1.1), -HL + 1, sx * (HW + 1.1), HL - 1, WALL + 0.3, 8, sx < 0 ? 0 : 1);
    // 顶部灯带
    for (let z = -HL + 2; z < HL; z += 6) box(0, WALL + 7, z, 6, 0.18, 0.5, A.warm, false);
    // 两侧高架走道（4.6m）+ 楼梯 + 栏杆
    for (const sx of [-1, 1]) {
      const cx = sx * (HW - 1.25);
      platform(cx, 4.6, 0, 2.5, 34, A.steel, A.steel, 0.3, true);
      for (const z of [-8.5, 0, 8.5]) box(cx + sx * 1.0, 0, z, 0.25, 4.3, 0.25, A.steel);
      railing(cx - sx * 1.25, -14.9, cx - sx * 1.25, 14.9, 4.6, A.orangeA);   // 南北两端楼梯口都留空
      stairs(sx * 7.1, 16, sx, 0, 1.6, 12, 4.6 / 12, 0.45, A.steel);
      stairs(sx * 7.1, -16, sx, 0, 1.6, 12, 4.6 / 12, 0.45, A.steel);     // 北端第二部楼梯：走道不再是 34m 长的单出口死路
    }
    // 中央：量子钻机（底座 + 核心 + 旋转环）
    box(0, 0, 0, 7, 0.8, 7, A.hangarIn); box(0, 0.8, 0, 4.6, 0.4, 4.6, A.steel);
    column(0, 1.2, 0, 1.4, 3.2, A.hangarIn, 20); cyl(0, 2.2, 0, 1.45, 1.45, 0.3, A.cyanGlow, 20); cyl(0, 3.6, 0, 1.45, 1.45, 0.3, A.cyanGlow, 20);
    for (const [x, z] of [[-2.8, -2.8], [2.8, -2.8], [-2.8, 2.8], [2.8, 2.8]]) { box(x, 0.8, z, 0.5, 4.5, 0.5, A.steel); box(x, 5.3, z, 0.7, 0.3, 0.7, A.warm, false); }
    // 机库内掩体：物资箱、雪地车
    for (const [x, z] of [[-8.7, -12], [-7.3, -12.3], [8, 11], [9.4, 11.3], [-9, 9], [10, -4]]) box(x, 0, z, 1.3, 1.3, 1.3, M.crate);
    box(-8.0, 1.3, -12.1, 1.3, 1.3, 1.3, M.crate);
    box(8, 0.6, -11, 5.2, 1.6, 2.6, A.orangeA); box(8.8, 2.2, -11, 2.6, 1.5, 2.4, A.orangeA, false); box(9.9, 2.4, -11, 0.1, 1.0, 2.0, M.glass, false);
    for (const sz of [-1, 1]) box(8, 0, -11 + sz * 1.45, 5.6, 0.9, 0.6, M.darkMetal, false);
    addCollider(5.2, 0, -12.6, 10.8, 3.7, -9.4);
  }

  // ---------- 西北：穹顶实验舱群 + 管廊 ----------
  const dome = (x: number, z: number, r: number) => {
    pushGeo(new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), A.dome, mat4([x, 0.5, z]));
    cyl(x, 0, z, r * 1.03, r * 1.05, 0.6, A.domeRib, 28);
    for (let k = 0; k < 4; k++) pushGeo(new THREE.TorusGeometry(r * 1.004, 0.09, 4, 24, Math.PI), A.domeRib, mat4([x, 0.5, z], [0, k * 45, 0]));
    const wy = r * 0.28, wr = Math.sqrt(r * r - (wy + 0.25 - 0.5) ** 2) - 0.02;   // 窗户贴在球面上
    for (let k = 0; k < 10; k++) { const a = k / 10 * 360; box(x + Math.sin(a * DEG) * wr, wy, z + Math.cos(a * DEG) * wr, 1.2, 0.5, 0.14, A.window, false, [0, a, 0]); }
    cyl(x, r + 0.5, z, 0.25, 0.35, 0.8, A.steel, 8); cyl(x, r + 1.3, z, 0.18, 0.18, 0.2, A.red, 8);
    // 十字形碰撞体近似圆形穹顶
    const a1 = r * 1.02, a2 = r * 0.42, a3 = r * 0.76;
    addCollider(x - a1, 0, z - a2, x + a1, r * 0.9, z + a2); addCollider(x - a2, 0, z - a1, x + a2, r * 0.9, z + a1);
    addCollider(x - a3, 0, z - a3, x + a3, r * 0.8, z + a3);
  };
  dome(-44, -40, 8); dome(-44, -16, 6); dome(-20, -42, 6);
  const tube = (x0: number, z0: number, x1: number, z1: number) => {
    strut([x0, 1.5, z0], [x1, 1.5, z1], 1.5, A.panelW, true);
    const L = Math.hypot(x1 - x0, z1 - z0), n = Math.floor(L / 2.2);
    for (let i = 1; i < n; i++) { const t = i / n; pushGeo(new THREE.TorusGeometry(1.56, 0.08, 4, 16), A.domeRib, mat4([x0 + (x1 - x0) * t, 1.5, z0 + (z1 - z0) * t], [0, x0 === x1 ? 0 : 90, 0])); }
    addCollider(Math.min(x0, x1) - (x0 === x1 ? 1.5 : 0), 0, Math.min(z0, z1) - (z0 === z1 ? 1.5 : 0), Math.max(x0, x1) + (x0 === x1 ? 1.5 : 0), 3.1, Math.max(z0, z1) + (z0 === z1 ? 1.5 : 0));
  };
  tube(-44, -32.5, -44, -21.5); tube(-36.5, -41, -25.5, -41);
  sign('LAB-1', -44, 4.2, -32.8, 3.4, 1.2, 0, '#f06a1c');

  // ---------- 东北：雷达塔（楼梯登顶 6m）+ 通讯桅杆 ----------
  {
    const tx = 42, tz = -42;
    platform(tx, 6, tz, 8, 8, A.steel, A.steel, 0.3, true);
    for (const [sx, sz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) strut([tx + sx * 3.8, 0, tz + sz * 3.8], [tx + sx * 3.8 + sz * 3.6, 5.7, tz + sz * 3.8 + sx * 3.6], 0.12, A.steel);
    stairs(29.75, -39, 1, 0, 1.6, 15, 0.4, 0.55, A.steel);
    railing(tx - 4, tz - 4, tx + 4, tz - 4, 6, A.orangeA); railing(tx + 4, tz - 4, tx + 4, tz + 4, 6, A.orangeA); railing(tx - 4, tz + 4, tx + 4, tz + 4, 6, A.orangeA);
    column(tx, 6, tz, 0.7, 2.2, A.panelW, 16);
    box(tx - 2.6, 6, tz - 2.6, 1.6, 2, 1.6, A.panelW); box(tx - 2.6, 6.8, tz - 1.79, 1.2, 0.5, 0.05, A.window, false);
    // 通讯桅杆
    const mx = 56, mz = -56;
    for (const [sx, sz] of [[-1, -1], [1, -1], [0, 1]]) strut([mx + sx * 1.6, 0, mz + sz * 1.6], [mx, 32, mz], 0.12, A.steel);
    for (let y = 4; y < 32; y += 4) { const k = 1.6 * (1 - y / 32); railing(mx - k, mz - k, mx + k, mz - k, y - 1, A.steel); }
    for (const y of [12, 22, 32]) cyl(mx, y, mz, 0.22, 0.22, 0.3, A.red, 8);
    addCollider(mx - 1.6, 0, mz - 1.6, mx + 1.6, 6, mz + 1.6);
  }
  const dishGrp = addDyn(new THREE.Group()); dishGrp.position.set(42, 8.2, -42);
  {
    const dish = new THREE.Mesh(new THREE.SphereGeometry(3.2, 20, 8, 0, Math.PI * 2, 0, Math.PI * 0.32), A.panelW);
    dish.rotation.x = -Math.PI / 2 - 0.5; dish.position.set(0, 1.6, 0.6); dish.castShadow = true; dishGrp.add(dish);
    const feed = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.6, 6), A.steel); feed.rotation.x = Math.PI / 2 - 0.5; feed.position.set(0, 2.2, 1.6); dishGrp.add(feed);
    const hub = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.0, 1.4), A.hangarIn); hub.position.y = 0.5; dishGrp.add(hub);
  }

  // ---------- 西南：板房营地（板房顶部 2.9m 可走，楼梯在西端）----------
  const CAB = [0xf06a1c, 0xe8edf2, 0x2f8f8a, 0xf2b51b, 0xe8edf2];
  const cabin = (x: number, y: number, z: number, color: number, collide = true) => {
    cbox(x, y, z, 6.1, 2.9, 2.6, A.cabin, color, collide);
    box(x + 1.8, y + 0.9, z + 1.31, 1.1, 0.8, 0.04, A.window, false); box(x - 1.5, y + 0.9, z + 1.31, 1.1, 0.8, 0.04, A.window, false);
    box(x - 2.4, y, z + 1.31, 0.9, 2.1, 0.05, A.hangarIn, false);
    box(x, y + 2.9, z, 6.2, 0.12, 2.7, A.snowCap, false);
  };
  const row1 = [-52, -43, -34, -25];
  row1.forEach((x, i) => cabin(x, 0, 26, CAB[i % CAB.length]));
  // 板房屋檐下的小冰柱(每间板房门口一小排,细节点缀)
  row1.forEach((x) => icicleRow(x - 2.6, 27.25, x + 2.6, 27.25, 2.85, 5, Math.round(x)));
  for (let i = 0; i < row1.length - 1; i++) platform((row1[i] + row1[i + 1]) / 2, 2.9, 26, 2.95, 1.3, A.steel, A.steel, 0.15, false);
  stairs(-60.5, 26, 1, 0, 1.6, 8, 2.9 / 8, 0.5, A.steel);
  platform(-55.8, 2.9, 26, 1.6, 2.6, A.steel, A.steel, 0.3, false);
  railing(-55.05, 24.7, -21.95, 24.7, 2.9, A.orangeA);
  [[-52, 1], [-43, 2], [-34, 1], [-25, 2]].forEach(([x, h], i) => { for (let k = 0; k < h; k++) cabin(x, k * 2.9, 40, CAB[(i + k + 1) % CAB.length]); });
  sign('CAMP', -38, 4.3, 27.36, 3, 1, 0, '#1a2430', '#f2b51b');
  // 开阔雪原上的散放补给板房（单层、带碰撞）：人造掩体，比岩石剪影更硬朗，颜色也是地标
  for (const [x, z, c] of [[20, -34, 0xf06a1c], [34, -26, 0xe8edf2], [8, -50, 0x2f8f8a], [48, -50, 0xf2b51b], [-36, 58, 0x2f8f8a], [-20, 50, 0xf06a1c], [14, 46, 0xe8edf2], [-62, -28, 0xf2b51b], [-36, -4.6, 0xe8edf2], [8, 56, 0x2f8f8a]] as number[][]) cabin(x, 0, z, c);

  // ---------- 东南：油料库 + 架空管线 ----------
  for (const [x, z] of [[40, 30], [53, 30], [40, 44], [53, 44]]) {
    column(x, 0, z, 4.4, 9, A.panelW, 28); cyl(x, 9, z, 0.8, 4.5, 1.6, A.panelW, 28);
    cyl(x, 3.2, z, 4.45, 4.45, 0.45, A.orangeA, 28); cyl(x, 9.2, z, 4.5, 4.5, 0.12, A.snowCap, 28);
  }
  for (let z = 4; z <= 30; z += 5) { box(31, 0, z, 0.35, 3.4, 0.35, A.steel); box(31, 3.4, z, 1.6, 0.25, 0.35, A.steel, false); }
  strut([30.6, 3.9, 4], [30.6, 3.9, 30], 0.28, A.steel, true); strut([31.4, 3.9, 4], [31.4, 3.9, 30], 0.2, A.orangeA, true);
  strut([30.6, 3.9, 4], [16, 3.9, 4], 0.28, A.steel, true); strut([31.4, 3.9, 30], [35.6, 3.9, 30], 0.2, A.orangeA, true);

  // ---------- 东侧：直升机坪 + 停放的垂直起降机 ----------
  {
    const px = 50, pz = 2;
    cyl(px, 0, pz, 8, 8, 0.15, A.hangarIn, 32); cyl(px, 0.15, pz, 7.2, 7.2, 0.01, A.orangeA, 32); cyl(px, 0.16, pz, 6.8, 6.8, 0.01, A.hangarIn, 32);
    box(px - 1.4, 0.15, pz, 0.6, 0.02, 4, A.panelW, false); box(px + 1.4, 0.15, pz, 0.6, 0.02, 4, A.panelW, false); box(px, 0.15, pz, 2.2, 0.02, 0.6, A.panelW, false);
    for (let k = 0; k < 12; k++) { const a = k / 12 * Math.PI * 2; box(px + Math.cos(a) * 7.8, 0.15, pz + Math.sin(a) * 7.8, 0.3, 0.15, 0.3, A.warm, false); }
    box(px + 3, 1.0, pz - 4, 9, 2.4, 2.8, A.panelW); box(px + 6.8, 1.5, pz - 4, 2, 1.6, 2.6, M.glass, false);
    box(px + 2.5, 2.1, pz - 4, 2.4, 0.3, 11, A.orangeA, false);
    for (const sz of [-5.2, 5.2]) { cyl(px + 2.5, 1.6, pz - 4 + sz, 0.9, 0.9, 2.2, A.hangarIn, 14); addCollider(px + 1.7, 0, pz - 4 + sz - 0.8, px + 3.3, 3.8, pz - 4 + sz + 0.8); }
    box(px - 2.5, 1.6, pz - 4, 2, 1.8, 0.4, A.panelW, false);
    addCollider(px - 1.5, 0, pz - 5.4, px + 7.8, 3.4, pz - 2.6);
  }

  // ---------- 路灯 ----------
  for (const [x, z] of [[-4.5, 30], [4.5, 44], [-4.5, -30], [4.5, -50], [-20, -3], [-48, -3], [22, 3], [60, 3], [-36, 18], [36, 18]]) {
    column(x, 0, z, 0.14, 5, A.steel, 8); box(x, 5, z, 0.8, 0.15, 0.4, A.steel, false); box(x + 0.25, 4.7, z, 0.45, 0.3, 0.32, A.warm, false);
  }
  // 雪堆（贴着墙根，无碰撞）
  for (const [x, z, sx, sz] of [[-16.6, -10, 1.8, 9], [16.6, 8, 1.8, 10], [-44, -48.5, 6, 2], [55, 22, 5, 2], [-60, 34, 3, 7]] as number[][]) pushGeo(new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), A.snowCap, mat4([x, -0.05, z], [0, 0, 0], [sx, 0.7, sz]));

  // ---------- 远景：雪山 + 风机 ----------
  farMountains(9, 230, 300, A.farSnow, 60, 120, 70, 120, 0.7);
  const rotors: THREE.Group[] = [];
  for (let i = 0; i < 6; i++) {
    const a = -0.9 + i * 0.38, r = 150 + (i % 2) * 18, x = Math.cos(a) * r, z = Math.sin(a) * r - 40;
    cyl(x, 0, z, 0.9, 1.4, 46, A.panelW, 10); box(x, 46, z, 5, 2, 2, A.panelW, false);
    // 风轮朝向基地（-X），叶片在 YZ 平面内旋转
    const g = addDyn(new THREE.Group()); g.position.set(x - 2.8, 47, z); g.rotation.set(0, Math.PI / 2, rr() * 6);
    for (let k = 0; k < 3; k++) { const blade = new THREE.Mesh(new THREE.BoxGeometry(0.9, 21, 0.3), A.panelW); blade.position.y = 10.5; const arm = new THREE.Group(); arm.rotation.z = k * Math.PI * 2 / 3; arm.add(blade); g.add(arm); }
    rotors.push(g);
  }

  finalizeLevel(80);

  // 钻机核心（动态）
  const core = addDyn(new THREE.Group()); core.position.set(0, 6.4, 0);
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.9, 0), new THREE.MeshStandardMaterial({ color: 0x0b3a44, emissive: 0x58f3ff, emissiveIntensity: 2.6, roughness: 0.15, flatShading: true }));
  crystal.scale.set(1, 1.7, 1); core.add(crystal);
  const ringA = new THREE.Mesh(new THREE.TorusGeometry(2.0, 0.08, 8, 48), A.cyanGlow), ringB = new THREE.Mesh(new THREE.TorusGeometry(2.5, 0.06, 8, 48), A.warm);
  core.add(ringA, ringB);
  const updSnow = snowfall();
  const animClouds = addClouds(10, 0x7f8ec0, 0.55, 60, 120);

  return {
    id: 'arctic', name: '北境研究站',
    playerStart: new V3(0, 0, 52), playerYaw: 0,
    bounds: { x: B, z: B }, airAlt: [5, 12],
    groundSpawns: [], airSpawns: [], waypoints: [],
    spawnDist: [28, 60], hunt: true,
    pickups: [[0, -14], [-32, -24], [45, 15], [-40, 33], [24, -48], [22, 34]],
    waves: [
      { roster: ['guard', 'guard', 'crawler', 'crawler', 'guard', 'drone', 'guard'], maxActive: 4 },
      { roster: ['guard', 'shield', 'mortar', 'drone', 'guard', 'rocket', 'medic', 'guard', 'drone', 'shield', 'guard'], maxActive: 5 },
      { roster: ['drone', 'phantom', 'guard', 'shield', 'rocket', 'crawler', 'crawler', 'crawler', 'mortar', 'guard', 'phantom', 'medic', 'drone', 'guard'], maxActive: 6 },
      { roster: ['shield', 'mortar', 'rocket', 'guard', 'phantom', 'drone', 'crawler', 'crawler', 'medic', 'shield', 'guard', 'mortar', 'crawler', 'crawler', 'rocket', 'phantom', 'drone', 'shield', 'guard', 'drone'], maxActive: 7 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x0b1433, skyHor: 0x7c88c4, skyBot: 0x6b7aa0, sunDir: [0.55, 0.2, -0.65], sunColor: 0xffb49a, sunInt: 2.4, sunGlow: [1.2, 0.6, 0.75],
      hemiSky: 0x7896de, hemiGround: 0xcad6ee, hemiInt: 0.9, envGround: 0xc8d4ea, envInt: 0.8,
      fog: 0x7d8bc0, fogNear: 50, fogFar: 300, exposure: 1.12, bloom: 0.6, aurora: 1, stars: 1, shadowSize: 40, shadowFollow: true,
    },
    menuCam: { center: new V3(0, 5, 0), radius: 44, height: 16 },
    animate(dt: number, now: number) {
      const t = now * 0.001;
      dishGrp.rotation.y += dt * 0.35;
      for (const g of rotors) g.rotation.z -= dt * 0.9;
      core.position.y = 6.4 + Math.sin(t * 1.1) * 0.2; crystal.rotation.y += dt * 0.6;
      ringA.rotation.set(Math.sin(t * 0.6) * 0.5 + 1.3, t * 0.8, 0); ringB.rotation.set(Math.cos(t * 0.4) * 0.4 + 1.7, -t * 0.5, 0.3);
      A.red.emissiveIntensity = Math.sin(t * 3) > 0.3 ? 6 : 0.4;
      A.cyanGlow.emissiveIntensity = 3.0 + Math.sin(t * 2.4) * 0.7;
      updSnow(now); animClouds(dt);
    },
  };
}
