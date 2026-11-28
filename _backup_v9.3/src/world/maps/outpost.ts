// 地图：山谷前哨 · 松岭镇（天穹升降站 A 区，可活动区域约 112m × 160m）
// 布局（北 = -Z）：南端棱镜小队集结点（出发点）→ 镇口（西：加油站，东：伐木场）→ 主街两侧民居 → 小镇广场（西：镇公所 + 钟楼，东：粮仓）
//                → 北段民居（东北：变电所）→ 赫利俄斯 07 号检查站（瞭望塔、B 区封锁闸门）
// 进攻路线：主街 / 西侧后巷（菜园、棚屋）/ 东侧（伐木场 → 粮仓 → 变电所）
// 高处：粮仓平屋顶（南北两道外挂楼梯 + 西侧货运电梯）、检查站瞭望塔（两道楼梯）
// 地标：东北方向远处直插云霄的天穹轨道缆绳（全图可见，v8 后续区域就在它脚下）
import * as THREE from 'three';
import { V3, mat4, mulberry32 } from '../../core/util';
import { M } from '../materials';
import { valleyMats } from '../materials2';
import { radialTex } from '../textures';
import { pushGeo, boxGeo, box, cyl, column, strut, stairs, building, platform, prismGeo, crate, addCollider, boundaryWalls, finalizeLevel, levelRoot, LV } from '../level';
import { addMover } from '../movers';
import { addClouds, sign } from './common';
import type { MapDef } from '../mapdef';

export const BX = 56, BZ = 80;
/** 天穹缆绳（升降站基座）的位置：v8 后续区域所在方向 */
export const TETHER = { x: 150, z: -380 };

let LOC: any = null;
const loc = () => (LOC ||= {
  pool: new THREE.MeshStandardMaterial({ color: 0x3f8aa6, roughness: 0.08, metalness: 0.1 }),
  straw: new THREE.MeshStandardMaterial({ color: 0xd6b25c, roughness: 0.95 }),
  hedge: new THREE.MeshStandardMaterial({ color: 0x4d7a3a, roughness: 0.95, flatShading: true }),
  burnt: new THREE.MeshStandardMaterial({ color: 0x3b3735, metalness: 0.4, roughness: 0.7 }),
});

/** A 区几何（合并之前的部分）。gateOpen=true：B 区闸门卷起，并且不生成闸门后的装饰岩石和北侧远山（与 B 区相连时用） */
export function buildZoneA(gateOpen = false) {
  LV.aoBound = 90;
  const V = valleyMats(), L = loc(), rr = mulberry32(714);
  const R = (a: number, b: number) => a + rr() * (b - a);

  // ---------- 地面 ----------
  pushGeo(boxGeo(440, 1, 440, 6), V.grass, mat4([0, -0.5, 0]));
  box(0, 0, 0, 12, 0.02, 2 * BZ + 60, V.asphalt, false);                                   // 主路（南北贯通）
  for (let z = -54; z < 78; z += 7) if (Math.abs(z) > 15) box(0, 0, z, 0.18, 0.026, 3, V.barnTrim, false);   // 中线
  box(0, 0, 0, 26, 0.035, 26, M.floor, false);                                               // 广场石砖
  box(-23, 0, 0, 6, 0.015, 108, V.dirt, false);                                               // 西侧后巷
  box(21, 0, 2, 16, 0.015, 7, V.dirt, false);                                                 // 广场 → 粮仓
  box(36, 0, 36, 30, 0.015, 30, V.dirt, false);                                               // 伐木场
  box(-38, 0, 42, 24, 0.03, 18, V.concrete, false);                                           // 加油站
  box(0, 0, -68, 112, 0.04, 24, V.concrete, false);                                           // 检查站
  box(0, 0, 68, 64, 0.015, 22, V.dirt, false);                                                // 集结点

  // ---------- 通用小件 ----------
  const sandbags = (x: number, z: number, len: number, alongX: boolean, h = 1.1) => {
    box(x, 0, z, alongX ? len : 0.9, h, alongX ? 0.9 : len, V.sandbag);
    box(x, h, z, alongX ? len - 0.3 : 0.7, 0.16, alongX ? 0.7 : len - 0.3, V.sandbag, false);
  };
  const jersey = (x: number, z: number, alongX: boolean) => {
    box(x, 0, z, alongX ? 3.2 : 0.7, 0.95, alongX ? 0.7 : 3.2, V.concrete);
    box(x, 0.55, z, alongX ? 3.22 : 0.72, 0.16, alongX ? 0.72 : 3.22, V.helRed, false);
  };
  const car = (x: number, z: number, alongX: boolean, mat: THREE.Material) => {   // 烧毁的车：4.4 × 1.9，车顶 1.95m
    const w = alongX ? 4.4 : 1.9, d = alongX ? 1.9 : 4.4;
    box(x, 0.32, z, w, 0.85, d, mat, false); box(x, 1.17, z, alongX ? 2.4 : 1.7, 0.75, alongX ? 1.7 : 2.4, L.burnt, false);
    for (const a of [-1.4, 1.4]) for (const s of [-1, 1]) cyl(x + (alongX ? a : s * 0.9), 0.215, z + (alongX ? s * 0.9 : a), 0.34, 0.34, 0.25, M.darkMetal, 10, alongX ? [90, 0, 0] : [0, 0, 90]);
    addCollider(x - w / 2, 0, z - d / 2, x + w / 2, 1.9, z + d / 2);
  };
  const container = (x: number, z: number, alongX: boolean, stack = 1, len = 6.1) => {   // 赫利俄斯物资箱：白 + 红带
    const w = alongX ? len : 2.44, d = alongX ? 2.44 : len;
    for (let k = 0; k < stack; k++) { box(x, k * 2.6, z, w, 2.6, d, V.helPanel, false); box(x, k * 2.6 + 1.9, z, w + 0.04, 0.35, d + 0.04, V.helRed, false); }
    addCollider(x - w / 2, 0, z - d / 2, x + w / 2, stack * 2.6, z + d / 2);
  };
  const bale = (x: number, z: number) => { cyl(x, 0.05, z, 0.75, 0.75, 1.4, L.straw, 14, [0, 0, 90]); addCollider(x - 0.7, 0, z - 0.75, x + 0.7, 1.5, z + 0.75); };
  const hedge = (x: number, z: number, len: number, alongX: boolean) => box(x, 0, z, alongX ? len : 1.1, 1.3, alongX ? 1.1 : len, L.hedge);
  const wall = (x: number, z: number, len: number, alongX: boolean) => {   // 菜园石墙 1.05m
    box(x, 0, z, alongX ? len : 0.45, 1.05, alongX ? 0.45 : len, M.stone);
    box(x, 1.05, z, alongX ? len + 0.1 : 0.6, 0.1, alongX ? 0.6 : len + 0.1, M.stone, false);
  };
  const tree = (x: number, z: number) => {   // 阔叶树（花坛 0.7m）
    box(x, 0, z, 2.3, 0.7, 2.3, M.stone); box(x, 0.62, z, 2.0, 0.1, 2.0, M.trunk, false);
    cyl(x, 0.7, z, 0.12, 0.2, 2.6, M.trunk, 8);
    for (let k = 0; k < 4; k++) {
      const r = 1.1 + rr() * 0.6, a = rr() * 6.28, o = k > 0 ? 0.6 : 0;
      pushGeo(new THREE.IcosahedronGeometry(r, 1), k % 2 ? M.leaf : M.leaf2, mat4([x + Math.cos(a) * o, 3.3 + k * 0.45 + rr() * 0.3, z + Math.sin(a) * o], [rr() * 40, rr() * 90, 0]));
    }
  };
  const pine = (x: number, z: number, s: number, collide: boolean) => {
    cyl(x, 0, z, 0.16 * s, 0.24 * s, 2.2 * s, V.timber, 6);
    for (let k = 0; k < 3; k++) pushGeo(new THREE.ConeGeometry((2.4 - k * 0.6) * s, (3.2 - k * 0.5) * s, 7), k % 2 ? V.pine2 : V.pine, mat4([x, (2.6 + k * 1.7) * s, z], [0, rr() * 60, 0]));
    if (collide) addCollider(x - 0.3 * s, 0, z - 0.3 * s, x + 0.3 * s, 6 * s, z + 0.3 * s);
  };
  const lamp = (x: number, z: number) => {
    cyl(x, 0, z, 0.08, 0.12, 4.2, M.darkMetal, 10); cyl(x, 0, z, 0.22, 0.26, 0.5, M.darkMetal, 10);
    box(x, 4.2, z, 0.5, 0.12, 0.5, M.darkMetal, false); box(x, 3.7, z, 0.34, 0.5, 0.34, M.lamp, false);
    addCollider(x - 0.2, 0, z - 0.2, x + 0.2, 4.3, z + 0.2);
  };

  // ---------- 主街民居（西排立面朝东，临街面 x = -10；东排临街面 x = 10）----------
  building(-14.5, 45, 9, 14, 8.5, M.plasterA, 'e', { seed: 0 });
  building(-14.5, 26, 9, 12, 10, M.plasterB, 'e', { seed: 1 });
  building(-14.5, -26, 9, 14, 9, M.plasterC, 'e', { seed: 2, awnings: false });
  building(-14.5, -45, 9, 12, 7.5, M.plasterA, 'e', { seed: 1, awnings: false });
  building(14.5, 44, 9, 14, 9, M.plasterB, 'w', { seed: 2 });
  building(14.5, 25, 9, 12, 8, M.plasterC, 'w', { seed: 0 });
  building(14.5, -26, 9, 14, 10.5, M.plasterA, 'w', { seed: 1 });
  building(14.5, -45, 9, 12, 8, M.plasterC, 'w', { seed: 2, awnings: false });
  // 镇公所（广场西侧）+ 钟楼（全镇最高，镇中心的地标）
  building(-19, 2, 12, 18, 9.5, M.stone, 'e', { seed: 1, awnings: false });
  {
    const x = -15.5, z = -10;
    box(x, 0, z, 5, 19, 6, M.stone);
    box(x, 19, z, 5.6, 0.5, 6.6, M.stone, false); box(x, 19.5, z, 4.4, 3.2, 5.4, M.plasterA, false);
    cyl(x + 2.25, 21.05, z, 1.1, 1.1, 0.1, V.barnTrim, 24, [0, 0, 90]); cyl(x, 21.05, z + 2.75, 1.1, 1.1, 0.1, V.barnTrim, 24, [90, 0, 0]);   // 钟面
    box(x + 2.32, 21.1, z, 0.04, 0.8, 0.08, M.darkMetal, false); box(x + 2.32, 21.1, z + 0.25, 0.04, 0.08, 0.55, M.darkMetal, false);
    box(x, 21.1, z + 2.82, 0.08, 0.8, 0.04, M.darkMetal, false); box(x - 0.25, 21.1, z + 2.82, 0.55, 0.08, 0.04, M.darkMetal, false);
    pushGeo(new THREE.ConeGeometry(4.0, 6, 4), M.roof, mat4([x, 25.7, z], [0, 45, 0]));
    cyl(x, 28.5, z, 0.05, 0.05, 2.2, M.darkMetal, 6);
  }
  sign('松岭镇 · 镇公所', -12.85, 6.2, 2, 6, 0.9, 90, '#3a2a1a', 'rgba(242,236,224,1)');

  // ---------- 小镇广场（x、z ±13）----------
  column(0, 0, 0, 3.2, 0.75, M.stone, 24);                         // 喷泉池
  cyl(0, 0.69, 0, 2.95, 2.95, 0.04, L.pool, 24);
  box(0, 0.75, 0, 1.6, 2.6, 1.6, M.stone);                           // 纪念碑：脉冲晶体（挡住主街南北向的长视线）
  box(0, 3.35, 0, 2.0, 0.3, 2.0, M.stone, false);
  pushGeo(new THREE.OctahedronGeometry(0.7, 0), M.glowCy, mat4([0, 4.5, 0], [0, 45, 0], [1, 1.7, 1]));
  for (const [x, z] of [[-9, -9], [9, -9], [-9, 9], [9, 9]]) tree(x, z);
  { // 市集摊位
    for (const [x, z] of [[-6, 10.5], [7, -10.5]]) {
      box(x, 0, z, 3.2, 0.95, 1.3, M.wood);
      for (const [dx, dz] of [[-1.5, -0.6], [1.5, -0.6], [-1.5, 0.6], [1.5, 0.6]]) cyl(x + dx, 0, z + dz, 0.05, 0.05, 2.5, M.darkMetal, 8);
      pushGeo(new THREE.BoxGeometry(3.6, 0.05, 1.9), M.fabT, mat4([x, 2.55, z], [-10, 0, 0]));
      for (let k = 0; k < 4; k++) box(x - 1.1 + k * 0.72, 0.95, z, 0.55, 0.3, 0.45, [M.orange, M.shutter, M.fabY, M.crate][k], false);
    }
  }
  for (const [x, z] of [[-11, 14], [11, 14], [-11, -14], [11, -14], [-11, 33], [11, 34], [-11, -36], [11, -35]]) lamp(x, z);
  // 指路牌：天穹升降站 →
  cyl(12, 0, 16.5, 0.07, 0.07, 3.2, M.darkMetal, 8);
  sign('天穹升降站 ↗', 12, 2.7, 16.56, 2.6, 0.5, 0, '#ffffff', 'rgba(64,96,138,1)');
  sign('天穹升降站 ↗', 12, 2.7, 16.44, 2.6, 0.5, 180, '#ffffff', 'rgba(64,96,138,1)');

  // ---------- 主街掩体（大件交错摆放，切断南北向的长视线）----------
  { // 南段：倒在路上的公交车 + 烧毁的车 + 沙袋
    const x = 3.2, z = 24;
    box(x, 0.4, z, 2.5, 2.8, 10, M.orange, false); box(x, 1.9, z, 2.55, 0.8, 9.6, M.glass, false); box(x, 3.2, z, 2.3, 0.15, 9.8, M.darkMetal, false);
    addCollider(x - 1.25, 0, z - 5, x + 1.25, 3.2, z + 5);
  }
  { // 翻倒的货车（车厢 3m 高）
    const x = -5.8, z = 38;
    box(x, 0.3, z, 2.4, 2.7, 6.5, V.helDark, false); box(x, 0.3, z - 4.3, 2.3, 2.2, 2.1, V.fuelRed, false);
    addCollider(x - 1.2, 0, z - 5.4, x + 1.2, 3.0, z + 3.25);
  }
  car(-5.5, 49, false, V.prism); car(6.5, 46, false, M.shutter); car(-6.2, 18.5, true, V.fuelRed);
  sandbags(0, 31, 4, true); sandbags(5.5, 54, 3.5, true); sandbags(-2.5, 44, 3, true);
  // 北段：赫利俄斯设置的路障（物资箱 + 水泥墩）
  container(-6.2, -21, true); container(6.2, -38, true); container(-7, -50, false);
  car(6, -28, false, L.burnt); car(-4.5, -32, true, V.prism);
  jersey(2, -17, true); jersey(-1.5, -44, true); jersey(4.5, -52, true);
  sandbags(3, -9, 0.9, false, 1.1);

  // ---------- 南端：棱镜小队集结点（出发点）----------
  { // 运输艇（停在东侧空地）
    const x = 23, z = 67;
    box(x, 0.9, z, 4.2, 2.8, 11, V.prism); box(x, 2.2, z, 4.25, 0.25, 11.05, V.prismOr, false);
    box(x, 3.7, z + 1, 3.4, 0.8, 7, V.prism, false); box(x, 1.4, z - 5.6, 3.6, 1.6, 0.3, M.glass, false);
    box(x, 2.4, z + 1.5, 15, 0.35, 3.6, V.prism);                                                // 机翼（高 2.4m，可以从下面钻过去）
    for (const s of [-1, 1]) { cyl(x + s * 7.6, 1.5, z + 1.5, 0.9, 0.9, 3.2, V.helDark, 12, [90, 0, 0]); cyl(x + s * 7.6, 3.07, z + 3.1, 0.75, 0.75, 0.06, M.glowCy, 12, [90, 0, 0]); }
    for (const [dx, dz] of [[-1.6, -4], [1.6, -4], [-1.6, 4], [1.6, 4]]) box(x + dx, 0, z + dz, 0.3, 0.9, 0.3, M.darkMetal);
    box(x, 0.45, z + 6.7, 3.4, 0.12, 2.6, V.prism, false, [-18, 0, 0]);                           // 尾部舱门
    sign('PRISM', x - 2.13, 2.9, z, 3, 0.7, -90, '#ff7a1a');
  }
  const tent = (x: number, z: number, w: number, l: number) => { pushGeo(prismGeo(l, w / 2, 2.5), V.tent, mat4([x, 0, z])); addCollider(x - l / 2, 0, z - w / 2, x + l / 2, 2.0, z + w / 2); };
  tent(-17, 66, 5, 7); tent(-28, 72, 5, 7); tent(-40, 64, 5, 6);
  for (const [x, z] of [[9, 73], [10.4, 73.2], [-9, 62], [-31, 61], [36, 74], [40, 60]]) crate(x, 0, z);
  crate(9.6, 1.3, 73.1);
  sandbags(-6, 58, 5, true); sandbags(7.5, 59.5, 4, true); sandbags(-26, 58.5, 4, true); sandbags(40, 66, 0.9, false, 1.1);
  sandbags(-48, 70, 0.9, false); sandbags(48, 72, 0.9, false); sandbags(-12, 76, 4, true); sandbags(12, 77, 4, true);
  { // 镇口牌坊
    for (const sx of [-7.5, 7.5]) box(sx, 0, 56, 0.6, 5.2, 0.6, V.timber);
    box(0, 5.2, 56, 16, 0.5, 0.7, V.timber, false); pushGeo(prismGeo(16.6, 0.8, 0.7), M.roof, mat4([0, 5.7, 56]));
    sign('松岭镇', 0, 4.4, 56.36, 5, 1.1, 0, '#f2ece0', 'rgba(94,63,40,1)');
    sign('松岭镇', 0, 4.4, 55.64, 5, 1.1, 180, '#f2ece0', 'rgba(94,63,40,1)');
  }

  // ---------- 西南：镇口加油站 ----------
  for (const [x, z] of [[-43.5, 37.5], [-32.5, 37.5], [-43.5, 46.5], [-32.5, 46.5]]) column(x, 0, z, 0.25, 5, V.canopy, 10);
  box(-38, 5, 42, 13, 0.7, 10, V.canopy, false); box(-38, 5.1, 42, 13.1, 0.3, 10.1, V.fuelRed, false);
  for (const z of [40, 44]) { box(-38, 0, z, 3.4, 0.25, 1.2, V.concrete); box(-38, 0.25, z, 0.9, 1.6, 0.7, V.fuelRed); box(-38, 1.2, z + 0.36, 0.6, 0.4, 0.02, M.lamp, false); }
  building(-49, 42, 8, 12, 4.6, M.plasterA, 'e', { roof: false, awnings: false });
  sign('加油站 · FUEL', -31.38, 5.35, 42, 6, 0.8, 90, '#ffffff', 'rgba(200,48,42,1)');
  car(-29, 50, true, V.helDark); car(-36, 31, true, M.shutter); sandbags(-27, 40, 3.5, false);

  // ---------- 西侧：后巷与菜园（侧翼路线）----------
  building(-40, 18, 8, 9, 6.5, M.plasterB, 'e', { seed: 2, awnings: false });
  building(-44, -6, 9, 10, 7, M.plasterC, 'e', { seed: 0, awnings: false });
  building(-40, -34, 8, 10, 6, M.plasterA, 'e', { seed: 1, awnings: false });
  wall(-29, 30, 8, false); wall(-29, 7, 6, false); wall(-29, -9, 6, false); wall(-29, -24, 8, false); wall(-29, -45, 7, false);
  wall(-33, 10, 8, true); wall(-34, -13, 9, true); wall(-46, 30, 9, true); wall(-50, -20, 7, false); wall(-48, 8, 7, false);
  bale(-34, 2); bale(-35.6, 2.2); bale(-52, -2); bale(-36, -20); bale(-37.6, -19.8); bale(-50, -42);
  { const x = -48, z = -28; box(x, 0, z, 4, 2.6, 3.2, M.crate); pushGeo(prismGeo(4.4, 1.9, 0.8), M.roof, mat4([x, 2.6, z])); }   // 工具棚
  box(-46, 0, 46 + 10, 4.5, 2.4, 3.5, M.glass);                                                     // 温室（加油站北侧）
  box(-34, 0, -48, 6, 2.4, 4, M.glass);                                                             // 温室（北段）
  { const x = -27, z = 22; column(x, 0, z, 0.9, 0.9, M.stone, 14); for (const s of [-1, 1]) cyl(x + s * 0.8, 0.9, z, 0.05, 0.05, 1.6, V.timber, 6); pushGeo(prismGeo(2.2, 0.9, 0.6), M.roof, mat4([x, 2.5, z])); }   // 水井
  box(-52, 0, 18, 1.2, 1.4, 5, V.log); box(-25, 0, -38, 3, 1.3, 1.2, V.log);
  tree(-35, -26); tree(-52, 25); tree(-35, 52); tree(-23, 15);

  // ---------- 东侧：粮仓（x 29~43，z -14~14，平屋顶 5m，可上）----------
  box(36, 0, 0, 14, 5, 28, V.barn);
  box(36, 4.5, 0, 14.25, 0.4, 28.25, V.barnTrim, false); box(36, 4.92, 0, 14.2, 0.1, 28.2, V.roofTar, false);
  for (const z of [-7, 5]) { box(28.95, 0, z, 0.1, 3.6, 4.2, V.timber, false); strut([28.88, 0.2, z - 2], [28.88, 3.4, z + 2], 0.12, V.barnTrim, false, 0.04); strut([28.88, 0.2, z + 2], [28.88, 3.4, z - 2], 0.12, V.barnTrim, false, 0.04); }
  sign('粮仓', 28.88, 4.0, 5, 2.4, 0.7, -90, '#f2ece0', 'rgba(94,63,40,1)');
  // 屋顶女儿墙（0.9m，楼梯口与电梯口留空）
  box(42.85, 5, 0, 0.3, 0.9, 28, V.barnTrim);
  box(29.15, 5, -7.8, 0.3, 0.9, 12.4, V.barnTrim); box(29.15, 5, 7.8, 0.3, 0.9, 12.4, V.barnTrim);
  for (const s of [-1, 1]) { box(33.9, 5, s * 13.85, 9.8, 0.9, 0.3, V.barnTrim); box(42.1, 5, s * 13.85, 1.8, 0.9, 0.3, V.barnTrim); }
  box(33, 5, -5, 1.6, 1.3, 1.6, V.helDark); box(35.5, 5, 6, 2.4, 1.0, 1.4, V.helDark); box(39, 5, -1, 1.2, 1.2, 3, V.helDark);   // 屋顶设备（掩体）
  // 外挂楼梯（南北各一道，10 级 × 0.5m）
  stairs(40, 23, 0, -1, 2.2, 10, 0.5, 0.9, M.darkMetal); stairs(40, -23, 0, 1, 2.2, 10, 0.5, 0.9, M.darkMetal);
  for (const s of [-1, 1]) for (const sx of [38.85, 41.15]) { strut([sx, 1.0, s * 23], [sx, 6.0, s * 14], 0.05, V.prismOr, true); strut([sx, 0.5, s * 23], [sx, 5.5, s * 14], 0.035, V.prismOr, true); }
  // 西侧货运电梯井（平台由 addMover 在合并之后创建）
  const LIFT = { x: 27.95, z: 0, w: 2.0, d: 2.4, top: 5.0 };
  for (const s of [-1, 1]) box(28.88, 0, s * 1.38, 0.14, 6.2, 0.14, M.darkMetal);
  box(28.88, 6.2, 0, 0.3, 0.2, 3.0, M.darkMetal, false); box(28.8, 6.0, 0, 0.05, 0.12, 0.6, M.glowCy, false);
  for (const s of [-1, 1]) { box(LIFT.x + s * (LIFT.w / 2 + 0.06), 0, 0, 0.1, 0.015, LIFT.d + 0.22, M.orange, false); box(LIFT.x, 0, s * (LIFT.d / 2 + 0.06), LIFT.w + 0.22, 0.015, 0.1, M.orange, false); }
  // 筒仓
  for (const z of [-7, 7]) {
    column(48.5, 0, z, 3, 15, V.silo, 20);
    pushGeo(new THREE.SphereGeometry(3, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), V.silo, mat4([48.5, 15, z]));
    for (let y = 2; y < 15; y += 3) cyl(48.5, y, z, 3.04, 3.04, 0.12, M.darkMetal, 20);
  }
  strut([48.5, 17.5, 0], [42, 5.4, 0], 0.7, M.darkMetal); strut([48.5, 16, -7], [48.5, 16, 7], 0.5, M.darkMetal);
  // 广场与粮仓之间：树篱、拖拉机、草垛
  hedge(19.5, -9, 6, false); hedge(24, 13, 5, true); hedge(25, -12.5, 4, true);
  { const x = 22, z = 7.5; box(x, 0.5, z, 2.0, 1.6, 3.4, V.fuelRed, false); box(x, 2.1, z + 0.6, 1.6, 0.8, 1.4, M.glass, false); for (const s of [-1, 1]) cyl(x + s * 1.1, 0.7, z + 0.9, 0.9, 0.9, 0.4, M.darkMetal, 14, [0, 0, 90]); addCollider(x - 1.3, 0, z - 1.7, x + 1.3, 2.4, z + 1.7); }
  bale(23, -5); bale(24.6, -4.6); bale(26, 17.5);

  // ---------- 东南：伐木场 ----------
  for (const [x, z] of [[29, 30], [41, 30], [29, 40], [41, 40]]) box(x, 0, z, 0.35, 4.2, 0.35, V.timber);
  pushGeo(prismGeo(13, 6.4, 1.6), M.roof, mat4([35, 4.2, 35]));
  box(35, 0, 35, 6, 1.0, 1.6, V.timber); cyl(35, 0.7, 35, 0.6, 0.6, 0.04, M.darkMetal, 20, [90, 0, 0]);
  const logs = (x: number, z: number, len: number, alongX: boolean, layers: number) => {
    for (let k = 0; k < layers; k++) for (let j = 0; j < 4 - k; j++) {
      const o = (j - (3 - k) / 2) * 0.62;
      cyl(x + (alongX ? 0 : o), 0.31 + k * 0.54 - len / 2, z + (alongX ? o : 0), 0.3, 0.3, len, V.log, 10, alongX ? [0, 0, 90] : [90, 0, 0]);
    }
    addCollider(x - (alongX ? len / 2 : 1.25), 0, z - (alongX ? 1.25 : len / 2), x + (alongX ? len / 2 : 1.25), layers * 0.54 + 0.1, z + (alongX ? 1.25 : len / 2));
  };
  logs(47, 31, 8, false, 3); logs(27, 47, 7, true, 3); logs(44, 47, 6, true, 2); logs(35, 54, 8, true, 3); logs(51, 42, 6, false, 2);
  for (const [z, len] of [[28, 8], [44, 8]]) { box(21.5, 0, z, 0.2, 1.2, len, V.timber); }
  car(24, 37, false, L.burnt);

  // ---------- 东北：变电所（铁丝网 + 变压器 + 高压塔，电线指向天穹方向）----------
  const fence = (x0: number, z0: number, x1: number, z1: number) => {
    const alongX = z0 === z1, len = Math.abs(alongX ? x1 - x0 : z1 - z0), n = Math.max(1, Math.round(len / 3));
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n, cx = x0 + (x1 - x0) * (t0 + t1) / 2, cz = z0 + (z1 - z0) * (t0 + t1) / 2;
      pushGeo(new THREE.PlaneGeometry(len / n, 2.6), V.fence, mat4([cx, 1.3, cz], [0, alongX ? 0 : 90, 0]));
      cyl(x0 + (x1 - x0) * t0, 0, z0 + (z1 - z0) * t0, 0.06, 0.06, 2.8, M.darkMetal, 6);
    }
    addCollider(Math.min(x0, x1) - 0.05, 0, Math.min(z0, z1) - 0.05, Math.max(x0, x1) + 0.05, 2.6, Math.max(z0, z1) + 0.05);
  };
  fence(24, -28, 34, -28); fence(38, -28, 48, -28); fence(24, -52, 48, -52); fence(24, -28, 24, -35); fence(24, -41, 24, -52); fence(48, -28, 48, -52);
  for (const [x, z] of [[29, -33], [29, -46], [43, -33], [43, -46]]) { box(x, 0, z, 3, 2.8, 2.2, V.helDark); for (const s of [-1, 1]) cyl(x + s * 0.8, 2.8, z, 0.12, 0.16, 0.9, V.canopy, 8); }
  const pylon = (x: number, z: number, h: number, collide: boolean) => {
    const b = h * 0.09, t = h * 0.025;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) strut([x + sx * b, 0, z + sz * b], [x + sx * t, h, z + sz * t], 0.22, M.darkMetal);
    for (let k = 1; k < 5; k++) { const y = h * k / 5, w = b + (t - b) * k / 5; box(x, y, z, w * 2, 0.15, 0.15, M.darkMetal, false); box(x, y, z, 0.15, 0.15, w * 2, M.darkMetal, false); }
    for (const y of [h * 0.78, h * 0.95]) box(x, y, z, h * 0.5, 0.3, 0.3, M.darkMetal, false);
    if (collide) for (const sx of [-1, 1]) for (const sz of [-1, 1]) addCollider(x + sx * b - 0.25, 0, z + sz * b - 0.25, x + sx * b + 0.25, 3, z + sz * b + 0.25);
    return [x, h * 0.95, z];
  };
  const towers = [pylon(36, -40, 26, true), pylon(74, -112, 30, false), pylon(104, -190, 32, false), pylon(128, -270, 34, false)];
  for (let i = 0; i + 1 < towers.length; i++) for (const s of [-1, 1]) {
    const a = towers[i], b = towers[i + 1], ha = (i === 0 ? 26 : 30 + (i - 1) * 2) * 0.24, hb = (30 + i * 2) * 0.24;
    strut([a[0] + s * ha, a[1], a[2]], [b[0] + s * hb, b[1], b[2]], 0.04, M.darkMetal, true);
  }

  // ---------- 北端：赫利俄斯 07 号检查站 ----------
  box(-32, 0, -79.2, 48, 7, 1.6, V.helPanel); box(32, 0, -79.2, 48, 7, 1.6, V.helPanel);           // 封锁墙
  for (const sx of [-1, 1]) { box(sx * 32, 5.4, -78.38, 48, 0.45, 0.06, V.helRed, false); box(sx * 32, 7, -79.2, 48.2, 0.3, 1.8, V.helDark, false); }
  for (const sx of [-1, 1]) { box(sx * 9, 0, -79.2, 2, 10, 2.4, V.helDark); box(sx * 9, 9.2, -77.95, 0.5, 0.5, 0.1, V.redGlow, false); }
  if (!gateOpen) {   // B 区闸门（关闭）
    box(0, 0, -79.4, 16, 8.4, 1.2, V.gate);
    box(0, 4.2, -78.78, 16, 0.3, 0.06, V.redGlow, false);
    for (let k = -3; k <= 3; k++) box(k * 2.2, 1.0, -78.77, 1.1, 0.25, 0.05, V.helRed, false, [0, 0, 35]);
  } else {           // 闸门已卷起：门帘收在顶梁下方，净高 7.2m
    box(0, 7.2, -79.4, 16, 1.2, 1.4, V.gate, false);
    box(0, 7.1, -78.66, 16, 0.1, 0.06, M.glowCy, false);
  }
  box(0, 8.4, -79.2, 20, 1.6, 2.4, V.helDark, false);
  sign('B 区 · 峡谷公路', 0, 9.2, -77.98, 9, 1.2, 0, '#ffffff', 'rgba(216,56,47,1)');
  for (const sx of [-1, 1]) {   // 岗亭 + 道闸
    const x = sx * 8.5, z = -64;
    box(x, 0, z, 3, 2.8, 3.4, V.helPanel); box(x, 2.8, z, 3.6, 0.3, 4, V.helRed, false); box(x - sx * 1.52, 1.1, z, 0.05, 1.0, 2.4, M.glass, false);
    strut([x - sx * 1.6, 1.1, z + 1.9], [sx > 0 ? -5 : 5, 1.1, z + 1.9], 0.12, V.helRed);
  }
  sign('赫利俄斯 · 07 号检查站', 8.5, 3.4, -61.98, 5.6, 0.6, 0, '#ffffff', 'rgba(44,48,56,1)');
  jersey(-2.5, -58, true); jersey(3, -61.5, true); jersey(-3, -70, true); jersey(2.8, -73.5, true);
  jersey(-15, -58, true); jersey(15, -60, true); jersey(-20, -75, false); jersey(19, -76, false); jersey(-36, -66, false); jersey(34, -58, true);
  for (const sx of [-1, 1]) { column(sx * 13, 0, -57.5, 0.25, 9, M.darkMetal, 10); box(sx * 13, 9, -57.5, 2.4, 0.3, 0.8, M.darkMetal, false); for (const d of [-0.7, 0.7]) box(sx * 13 + d, 8.6, -57.5, 0.6, 0.4, 0.5, M.lamp, false); }
  container(24, -62, true, 2); container(37, -71, false); container(-41, -60, true); container(-46, -73, false, 2); container(47, -61, true); container(-8, -74, true);
  { const x = 25, z = -73; box(x, 0, z, 8, 3, 4.5, V.helPanel); box(x, 2.0, z + 2.27, 6, 0.5, 0.05, M.lamp, false); box(x, 3, z, 8.3, 0.2, 4.8, V.helRed, false); cyl(x + 3, 3, z, 0.08, 0.08, 6, M.darkMetal, 6); }
  { // 瞭望塔（平台 5m，南、东各一道楼梯）
    const x = -26, z = -66, Y = 5;
    platform(x, Y, z, 5, 5, V.helPanel, M.darkMetal, 0.3);
    box(x, Y, z - 2.35, 5, 0.9, 0.3, V.sandbag); box(x - 2.35, Y, z, 0.3, 0.9, 5, V.sandbag);
    box(x - 2.2, Y, z + 2.35, 0.6, 0.9, 0.3, V.sandbag); box(x + 1.2, Y, z + 2.35, 2.6, 0.9, 0.3, V.sandbag);
    box(x + 2.35, Y, z - 1.6, 0.3, 0.9, 1.8, V.sandbag); box(x + 2.35, Y, z + 2.1, 0.3, 0.9, 0.8, V.sandbag);
    for (const [dx, dz] of [[-2.3, -2.3], [2.3, -2.3], [-2.3, 2.3], [2.3, 2.3]]) cyl(x + dx, Y, z + dz, 0.06, 0.06, 2.6, M.darkMetal, 6);
    box(x, Y + 2.6, z, 5.6, 0.25, 5.6, V.helRed, false);
    box(x - 1.6, Y + 2.1, z - 1.6, 0.7, 0.5, 0.7, M.lamp, false);
    stairs(-27, -55.5, 0, -1, 1.6, 10, 0.5, 0.8, M.darkMetal);
    stairs(-15.5, -65, -1, 0, 1.6, 10, 0.5, 0.8, M.darkMetal);
  }

  // ---------- 山谷两侧岩壁、峡谷口、松林 ----------
  for (let z = -120; z <= 130; z += 11) for (const s of [-1, 1]) {
    const r = R(13, 20), x = s * (BX + 1.5 + r + R(0, 5));   // 内缘留在边界外，不会让岩石插进可走区域
    pushGeo(new THREE.IcosahedronGeometry(r, 0), V.rock, mat4([x, R(-2, 5), z], [R(0, 90), R(0, 90), R(0, 90)], [1, R(1.4, 2.1), 1]));
    const r2 = R(24, 34);
    pushGeo(new THREE.IcosahedronGeometry(r2, 0), V.rock, mat4([s * (BX + 6 + r2 + R(4, 14)), R(8, 22), z + R(-5, 5)], [R(0, 90), R(0, 90), R(0, 90)], [1, R(1.3, 1.9), 1]));
  }
  for (let z = -95; z >= -175; z -= 12) for (const s of [-1, 1]) {   // 闸门后的峡谷口（B 区方向）
    const r = R(14, 22), m4 = mat4([s * (11 + r + R(0, 4) + (-95 - z) * 0.05), R(4, 14), z], [R(0, 90), R(0, 90), R(0, 90)], [1, R(1.8, 2.6), 1]);   // 先算完随机数，两种模式下 A 区其余部分保持一致
    if (!gateOpen) pushGeo(new THREE.IcosahedronGeometry(r, 0), V.rock, m4);
  }
  for (let z = BZ + 6; z <= 140; z += 10) for (let x = -60; x <= 60; x += 9) pine(x + R(-3, 3), z + R(-3, 3), R(1.1, 1.6), false);
  for (let z = -76; z <= 76; z += 6.5) for (const s of [-1, 1]) {
    if (rr() < 0.55) pine(s * R(58, 68), z + R(-2, 2), R(1.0, 1.5), false);
    const inside = !(z < -50 && z > -80) && !(s < 0 && z > 28 && z < 56) && !(s > 0 && (Math.abs(z) < 12 || (z > 36 && z < 48))) && rr() < 0.5;   // 检查站、加油站、筒仓、原木堆附近不种
    if (inside) pine(s * R(51.5, 54), z + R(-1.5, 1.5), R(0.8, 1.1), true);
  }
  // 远山（带雪顶）
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2 + 0.25, r = 280 + rr() * 60, h = 120 + rr() * 70, rb = 80 + rr() * 45, yaw = rr() * 90;
    if (gateOpen && Math.sin(a) < -0.85) continue;   // 正北方的两座远山会压在 B 区峡谷上
    pushGeo(new THREE.ConeGeometry(rb, h, 7), V.farRock, mat4([Math.cos(a) * r, h / 2 - 4, Math.sin(a) * r], [0, yaw, 0]));
    const hc = h * 0.3;
    pushGeo(new THREE.ConeGeometry(rb * 0.3 + 1, hc, 7), V.snowCap, mat4([Math.cos(a) * r, h - 4 - hc / 2 + 0.6, Math.sin(a) * r], [0, yaw, 0]));
  }
  // ---------- 补充掩体（掩体距离热力图里 > 8m 的空地）----------
  const drums = (x: number, z: number) => { for (const [dx, dz] of [[0, 0], [0.75, 0.2], [0.3, 0.8]]) cyl(x + dx, 0, z + dz, 0.38, 0.38, 1.15, V.fuelRed, 12); addCollider(x - 0.4, 0, z - 0.4, x + 1.15, 1.15, z + 1.2); };
  car(6.5, 65.5, false, V.prism); sandbags(-3.5, 66.5, 3, true);                                                      // 出生点前
  for (const s of [-1, 1]) { box(s * 7.5, 0, s * 1.5, 1.2, 0.6, 4.2, M.stone); box(s * 7.5, 0.6, s * 1.5, 1.0, 0.7, 3.9, L.hedge); }   // 广场花坛
  { const x = -2.5, z = -13.6; box(x, 0, z, 2.2, 2.4, 2.2, M.shutter); box(x, 2.4, z, 2.8, 0.2, 2.8, V.helDark, false); }   // 报亭
  crate(-52, 0, 75); crate(-50.6, 0, 75.3); crate(-51.4, 1.3, 75.1); drums(-46, 77);                               // 西南角
  crate(52, 0, 76); drums(47, 74);                                                                                    // 东南角
  drums(52.5, -1); bale(51.5, 17); bale(53.1, 17.2);                                                                 // 东侧
  crate(-52, 0, -64); crate(-52.2, 0, -62.6); drums(-49, -68); crate(52, 0, -72); crate(52.2, 1.3, -72.1);           // 检查站两角
  return { LIFT };
}

/** 缆绳的全局开关：podsHidden = true 时隐藏沿缆绳爬升的货舱（战役乘货运电梯时，货舱会穿过电梯平台） */
export const tetherCtl = { podsHidden: false };
/** 天穹缆绳（全图地标）：各区共用；返回每帧动画（货舱沿缆绳上升）。near：站在缆绳脚下（D 区），基座光晕缩小、货舱从 100m 高处开始爬 */
export function addTether(near: boolean | 'auto' = false) {
  // 缆绳：自发光、不受雾影响；顶部按高度渐隐（相机远裁剪面 700m，缆绳在约 450m 外，超过约 520m 高就会被裁掉）
  const fadeCyl = (r: number, rgb: number[], k0: number) => {
    const g = new THREE.CylinderGeometry(r, r, 900, 12, 18, true); g.translate(0, 450, 0);
    const p = g.attributes.position, col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { const y = p.getY(i), f = (1 - Math.min(1, Math.max(0, (y - 240) / 280))) * k0; col[i * 3] = rgb[0] * f; col[i * 3 + 1] = rgb[1] * f; col[i * 3 + 2] = rgb[2] * f; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide }));
  };
  const tether = new THREE.Group(); tether.position.set(TETHER.x, 0, TETHER.z); levelRoot.add(tether);
  tether.add(fadeCyl(1.8, [1.4, 4.2, 5.0], 1), fadeCyl(7, [0.12, 0.45, 0.55], 1));
  const baseGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: radialTex([[0, 'rgba(255,255,255,1)'], [0.3, 'rgba(120,240,255,0.5)'], [1, 'rgba(0,0,0,0)']], 64), color: new THREE.Color(1.2, 2.6, 3.0), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
  const nr = near === true;
  baseGlow.position.set(0, nr ? 32 : 40, 0); baseGlow.scale.set(nr ? 48 : 150, nr ? 30 : 90, 1); tether.add(baseGlow);
  const podMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 2.4, 1.4), fog: false });
  const y0 = near ? 100 : 40;
  const pods = [0, 1, 2].map(i => { const m = new THREE.Mesh(new THREE.BoxGeometry(7, 5, 7), podMat); m.position.y = y0 + i * (480 - y0) / 3; tether.add(m); return m; });
  // auto：按观察点到缆绳的距离，在「脚下」和「远处」两种光晕之间过渡（全线地图用）
  return (dt: number, fx?: number, fz?: number) => {
    for (const p of pods) { p.position.y += dt * 22; if (p.position.y > 480) p.position.y = y0; p.visible = !tetherCtl.podsHidden && p.position.y < 460; }
    if (near === 'auto' && fx !== undefined && fz !== undefined) {
      const k = Math.min(1, Math.max(0, (Math.hypot(fx - TETHER.x, fz - TETHER.z) - 80) / 220));
      baseGlow.scale.set(48 + 102 * k, 30 + 60 * k, 1); baseGlow.position.y = 32 + 8 * k;
    }
  };
}

/** A 区合并之后的部分：粮仓货梯、天穹缆绳、云；返回每帧动画 */
export function zoneAExtras(LIFT: { x: number; z: number; w: number; d: number; top: number }, sky = true) {   // sky=false：缆绳和云由全线地图统一生成
  const V = valleyMats();
  // ---------- 合并之后：电梯、天穹缆绳 ----------
  addMover({ name: '粮仓货梯', w: LIFT.w, d: LIFT.d, stops: [[LIFT.x, 0.3, LIFT.z], [LIFT.x, LIFT.top, LIFT.z]], mode: 'call', speed: 2.6 });
  const animTether = sky ? addTether() : (_dt: number) => {};
  const animClouds = sky ? addClouds(14, 0xffffff, 0.85, 90, 150) : (_dt: number) => {};
  return (dt: number, now: number) => {
    const t = now * 0.001;
    animTether(dt);
    V.redGlow.emissiveIntensity = Math.sin(t * 3.2) > 0.2 ? 4 : 0.8;
    M.glowCy.emissiveIntensity = 2.8 + Math.sin(t * 2.2) * 0.6;
    animClouds(dt);
  };
}

export function buildOutpost(): MapDef {
  const { LIFT } = buildZoneA(false);
  boundaryWalls(BX, BZ);
  finalizeLevel(80);
  const anim = zoneAExtras(LIFT);
  return {
    id: 'outpost', name: '山谷前哨',
    playerStart: new V3(0, 0, 71), playerYaw: -0.2,   // 开局面朝北偏东：主街、钟楼和远处的缆绳同时入画
    bounds: { x: BX, z: BZ }, airAlt: [6, 14],
    groundSpawns: [], airSpawns: [], waypoints: [],   // 由导航栅格自动生成
    spawnDist: [28, 62], hunt: true,
    pickups: [[-32, 24], [24, 42], [-8, -6], [30, -38], [-40, -55], [12, 64]],
    waves: [
      { roster: ['guard', 'guard', 'drone', 'guard', 'crawler', 'crawler', 'guard'], maxActive: 4 },
      { roster: ['guard', 'shield', 'rocket', 'drone', 'guard', 'medic', 'mortar', 'guard', 'drone'], maxActive: 5 },
      { roster: ['shield', 'rocket', 'guard', 'crawler', 'crawler', 'crawler', 'phantom', 'drone', 'mortar', 'guard', 'medic', 'guard', 'rocket'], maxActive: 6 },
      { roster: ['shield', 'rocket', 'mortar', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'medic', 'shield', 'rocket', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'shield', 'guard'], maxActive: 7 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x2f6fd0, skyHor: 0xcfe4f4, skyBot: 0x9fae8a, sunDir: [0.5, 0.58, 0.55], sunColor: 0xfff0d8, sunInt: 3.0, sunGlow: [1.0, 0.85, 0.6],
      hemiSky: 0xc4dcff, hemiGround: 0x7d8a5a, hemiInt: 0.6, envGround: 0x7d8a5a, envInt: 0.65,
      fog: 0xc3d7e6, fogNear: 80, fogFar: 420, exposure: 1.05, bloom: 0.45, aurora: 0, stars: 0, shadowSize: 42, shadowFollow: true,
    },
    menuCam: { center: new V3(4, 6, -4), radius: 52, height: 26 },
    animate(dt: number, now: number) { anim(dt, now); },
  };
}
