// 天穹升降站 D 区：升降站基座（C 区东墙闸门 x = 57 → 东崖 x = 206，z -470 ~ -340）+ C–D 连通地图「天穹 C–D 区」
// 中心是天穹缆绳的锚固基座 T = (150, -380)：
//   地面层（y 0）：基座周围的环形广场，L1 平台下面可以穿行（净高 5.6m，24 根柱子）
//   L1 环形平台（y 6，r ≤ 29）：东、西两道 12 级楼梯 + 南侧货梯（地面 ↔ L1）上来
//   L2 环形平台（y 12，r ≤ 20）：南、北两道楼梯从 L1 上来（L1 上的一圈 12 根柱子撑着它）
//   L3 锚固核心顶（y 18，r ≤ 11）：东、西两道楼梯从 L2 上来；中间是 8 × 8m 的货运电梯（第 4 章坐它沿缆绳攀升；调试接口可以试运行）
// 主题小区：D1 闸门检查口（白 / 红）→ D2 西北货场（黄色吊塔 + 橙色货舱）/ 西南货场 → D3 基座（白 + 青色灯带）
//   → D4 北侧电容阵列（青）→ D5 东北控制中心（深灰 / 蓝）、东侧 2 号吊塔 → D6 东南维修机库（橙）
// 平台边缘只有 25cm 的路缘、没有护栏，可以直接跳到下一层（本作没有摔落伤害）。地面敌人到不了平台，平台是玩家与无人机的空间
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3, mat4, mulberry32 } from '../../core/util';
import { M } from '../materials';
import { valleyMats } from '../materials2';
import { pushGeo, boxGeo, box, cyl, column, strut, stairs, crate, addCollider, boundaryWalls, finalizeLevel, levelRoot } from '../level';
import { addMover } from '../movers';
import { sign } from './common';
import { addTether, TETHER } from './outpost';
import { C_SOUTH } from './canyon';
import { buildZoneC, zoneCExtras, kmat } from './cooling';
import type { MapDef } from '../mapdef';

const T = TETHER;                          // (150, -380)
export const R1 = 29, R2 = 20, RC = 11;    // L1、L2 外半径，锚固核心半径
export const Y1 = 6, Y2 = 12, Y3 = 18;
export const D_EAST = 206;
/** 货运电梯：名字（任务脚本按名字找）与攀升终点高度 */
export const CARGO = { name: '货运电梯', top: 150 };

/** 圆盘平台的碰撞：沿 z 切成约 1m 宽的条带，每条一个 AABB（宽度取条带中线处的弦长；与圆的误差 < 0.3m） */
function discColliders(cx: number, cz: number, r: number, y0: number, y1: number, step = 1) {
  const n = Math.ceil(2 * r / step), s = 2 * r / n;
  for (let i = 0; i < n; i++) {
    const za = cz - r + i * s, zb = za + s, dz = Math.abs((za + zb) / 2 - cz), hw = Math.sqrt(Math.max(0, r * r - dz * dz));
    if (hw > 0.3) addCollider(cx - hw, y0, za, cx + hw, y1, zb);
  }
}
/** 车床体的单个面（两点轮廓）：法线方向由轮廓走向决定（见 THREE.LatheGeometry） */
const ringFace = (a: number[], b: number[], mat: THREE.Material, seg = 56) =>
  pushGeo(new THREE.LatheGeometry([new THREE.Vector2(a[0], a[1]), new THREE.Vector2(b[0], b[1])], seg), mat, mat4([T.x, 0, T.z]));
/** 环形平台板（外半径 r、顶面 y、厚 th）：顶面 + 外侧面 + 底面 + 边缘灯带 + 路缘 */
function ringSlab(r: number, rIn: number, y: number, th: number, top: THREE.Material, side: THREE.Material) {
  const K = kmat();
  ringFace([r, y], [rIn, y], top);                      // 顶面（朝上）
  ringFace([r, y - th], [r, y], side);                  // 外侧面（朝外）
  ringFace([rIn, y - th], [r, y - th], side);           // 底面（朝下）
  ringFace([r + 0.02, y - th + 0.08], [r + 0.02, y - th + 0.2], M.glowCy);   // 灯带
  ringFace([r - 0.02, y], [r - 0.02, y + 0.25], M.fabY); ringFace([r - 0.02, y + 0.25], [r - 0.32, y + 0.25], K.grate);   // 路缘
}

/** 吊塔：塔身是 2m 方形桁架（合并进静态几何）；回转部分（吊臂、平衡臂、驾驶室、小车与吊钩）每种材质合并成一个网格，返回它以便转动 */
function towerCrane(x: number, z: number, h: number, jib: number, yaw: number) {
  const V = valleyMats(), K = kmat();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(x + sx * 0.9, 0, z + sz * 0.9, 0.24, h, 0.24, K.yellow, false);
  for (let y = 0; y < h - 1; y += 3) {
    strut([x - 0.9, y, z - 0.9], [x + 0.9, y + 3, z - 0.9], 0.1, K.yellow); strut([x - 0.9, y, z + 0.9], [x + 0.9, y + 3, z + 0.9], 0.1, K.yellow);
    strut([x - 0.9, y, z - 0.9], [x - 0.9, y + 3, z + 0.9], 0.1, K.yellow); strut([x + 0.9, y, z - 0.9], [x + 0.9, y + 3, z + 0.9], 0.1, K.yellow);
  }
  box(x, 0, z, 3.4, 1.2, 3.4, V.concrete); addCollider(x - 1.05, 0, z - 1.05, x + 1.05, h, z + 1.05);
  const parts: Record<string, THREE.BufferGeometry[]> = {};
  const P = (mat: string, w: number, hh: number, d: number, px: number, py: number, pz: number, rz = 0) => {
    const g = new THREE.BoxGeometry(w, hh, d); g.applyMatrix4(new THREE.Matrix4().makeRotationZ(rz)); g.translate(px, py, pz); (parts[mat] ||= []).push(g);
  };
  P('yellow', 2.6, 1.4, 2.6, 0, 0.7, 0);                                    // 回转台
  P('yellow', jib, 1.2, 1.2, jib / 2 + 1, 1.8, 0);                          // 吊臂（+x）
  for (let k = 3; k < jib; k += 3) P('yellow', 0.12, 1.2, 1.22, k, 1.8, 0, 0.6);   // 吊臂斜撑（看起来像桁架）
  P('yellow', 12, 1.0, 1.6, -6, 1.7, 0);                                    // 平衡臂（-x）
  P('dark', 3.2, 2.4, 2.4, -10.5, 1.0, 0);                                  // 配重
  P('yellow', 1.0, 6, 1.0, 0, 4.4, 0);                                      // 塔帽
  const tie = (x1: number) => { const dx = x1, dy = 1.8 - 7.2, L = Math.hypot(dx, dy); P('dark', L, 0.08, 0.08, x1 / 2, (7.2 + 1.8) / 2, 0, Math.atan2(dy, dx)); };
  tie(jib * 0.7); tie(-11);                                                 // 拉杆
  P('glass', 2.0, 2.0, 2.2, 1.6, -0.6, 1.4);                                // 驾驶室
  const tx = jib * 0.55; P('dark', 2.2, 0.6, 1.6, tx, 0.9, 0);              // 小车
  P('dark', 0.06, 14, 0.06, tx, -6.2, 0); P('red', 1.4, 0.9, 1.0, tx, -13.6, 0);   // 钢丝绳 + 吊钩
  const mats: Record<string, THREE.Material> = { yellow: K.yellow, dark: M.darkMetal, glass: M.glass, red: V.helRed };
  const top = new THREE.Group(); top.position.set(x, h, z); top.rotation.y = yaw;
  for (const k in parts) { const m = new THREE.Mesh(mergeGeometries(parts[k], false)!, mats[k]); m.castShadow = true; top.add(m); }
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), V.redGlow); lamp.position.set(0, 7.6, 0); top.add(lamp);
  levelRoot.add(top);
  return top;
}

/** D 区几何（合并之前的部分）；返回货梯参数与两座吊塔的回转部分 */
export function buildZoneD() {
  const V = valleyMats(), K = kmat(), rr = mulberry32(1388);
  const R = (a: number, b: number) => a + rr() * (b - a);

  // ---------- 道路与地面标线（地面是 C 区铺好的混凝土）----------
  box(93, 0, -400, 72, 0.04, 9, V.asphalt, false);                                       // 闸门 → 基座
  for (let x = 60; x < 128; x += 6) box(x, 0, -400, 3, 0.05, 0.16, M.fabY, false);
  ringFace([R1 + 6, 0.03], [R1 + 4.5, 0.03], M.fabY);                                    // 基座外圈警示线
  ringFace([R1 + 4.4, 0.025], [R1 - 0.5, 0.025], V.asphalt);
  // 货舱轨道：西北货场 → 基座西侧
  for (const dz of [-0.75, 0.75]) box(108, 0, -428 + dz, 46, 0.14, 0.1, M.darkMetal, false);
  for (let x = 86; x < 131; x += 2.2) box(x, 0, -428, 0.24, 0.06, 2.2, V.timber, false);

  // ---------- 通用小件 ----------
  const sandbags = (x: number, z: number, len: number, alongX: boolean, h = 1.1) => {
    box(x, 0, z, alongX ? len : 0.9, h, alongX ? 0.9 : len, V.sandbag);
    box(x, h, z, alongX ? len - 0.3 : 0.7, 0.16, alongX ? 0.7 : len - 0.3, V.sandbag, false);
  };
  const jersey = (x: number, z: number, alongX: boolean) => {
    box(x, 0, z, alongX ? 3.2 : 0.7, 0.95, alongX ? 0.7 : 3.2, V.concrete);
    box(x, 0.55, z, alongX ? 3.22 : 0.72, 0.16, alongX ? 0.72 : 3.22, V.helRed, false);
  };
  const container = (x: number, z: number, alongX: boolean, stack = 1, mat: THREE.Material = V.helPanel, len = 6.1) => {
    const w = alongX ? len : 2.44, d = alongX ? 2.44 : len;
    for (let k = 0; k < stack; k++) { box(x, k * 2.6, z, w, 2.6, d, mat, false); box(x, k * 2.6 + 1.9, z, w + 0.04, 0.35, d + 0.04, V.helRed, false); }
    addCollider(x - w / 2, 0, z - d / 2, x + w / 2, stack * 2.6, z + d / 2);
  };
  const drums = (x: number, z: number, mat: THREE.Material = V.fuelRed) => { for (const [dx, dz] of [[0, 0], [0.75, 0.2], [0.3, 0.8]]) cyl(x + dx, 0, z + dz, 0.38, 0.38, 1.15, mat, 12); addCollider(x - 0.4, 0, z - 0.4, x + 1.15, 1.15, z + 1.2); };
  const pod = (x: number, z: number) => {   // 待装的货舱：白色外壳 + 橙色发光棱边（和缆绳上爬的货舱同一种）
    box(x, 0, z, 5.2, 0.5, 5.2, M.darkMetal); box(x, 0.5, z, 5, 4.2, 5, K.white);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(x + sx * 2.5, 0.5, z + sz * 2.5, 0.16, 4.2, 0.16, M.glowOr, false);
    box(x, 4.7, z, 5.04, 0.14, 5.04, M.glowOr, false);
    sign('PULSE CARGO', x, 2.6, z + 2.52, 3.6, 0.6, 0, '#2c3038');
  };
  const floodlight = (x: number, z: number) => {
    column(x, 0, z, 0.18, 8, M.darkMetal, 8); box(x, 8, z, 1.8, 0.25, 0.6, M.darkMetal, false);
    for (const d of [-0.5, 0.5]) box(x + d, 7.7, z, 0.5, 0.4, 0.4, M.lamp, false);
  };
  const ax = (r: number, deg: number) => T.x + Math.cos(deg * Math.PI / 180) * r, az = (r: number, deg: number) => T.z + Math.sin(deg * Math.PI / 180) * r;

  // ---------- D3 基座 ----------
  // 锚固核心（r 11，高 18）：白色外壳 + 12 条竖向青色灯带 + 两道环带；顶面就是 L3
  cyl(T.x, 0, T.z, RC, RC, Y3, K.white, 48);
  for (const y of [5.4, 11.4]) cyl(T.x, y, T.z, RC + 0.06, RC + 0.06, 0.5, K.blue, 48);
  for (let k = 0; k < 12; k++) { const a = (k + 0.5) / 12 * 360; box(ax(RC + 0.03, a), 0.6, az(RC + 0.03, a), 0.12, 4.4, 0.5, M.glowCy, false, [0, -a, 0]); }
  for (let k = 0; k < 12; k++) { const a = k / 12 * 360; box(ax(RC + 0.03, a), 12.6, az(RC + 0.03, a), 0.12, 4.6, 0.5, M.glowCy, false, [0, -a, 0]); }
  ringFace([RC - 0.02, Y3], [RC - 0.02, Y3 + 0.25], M.fabY); ringFace([RC + 0.04, Y3 - 0.4], [RC + 0.04, Y3 - 0.2], M.glowCy);
  discColliders(T.x, T.z, RC, 0, Y3);
  for (const s of [-1, 1]) box(T.x, 0, T.z + s * (RC + 0.03), 2.4, 3.2, 0.12, V.gate, false);   // 核心底部检修门（南北各一，装饰；东西两侧是楼梯井）
  // L1（y 6，r 29）与 L2（y 12，r 20）
  ringSlab(R1, RC, Y1, 0.4, K.grate, K.white); discColliders(T.x, T.z, R1, Y1 - 0.4, Y1);
  ringSlab(R2, RC, Y2, 0.4, K.grate, K.white); discColliders(T.x, T.z, R2, Y2 - 0.4, Y2);
  // 柱子：地面层两圈（r 17、25.5）、L1 上一圈（r 18.5，撑 L2）；角度错开楼梯所在的四个正方向
  for (let k = 0; k < 12; k++) {
    const a = 15 + k * 30;
    for (const r of [17, 25.5]) column(ax(r, a), 0, az(r, a), 0.45, Y1 - 0.4, K.white, 12);
    column(ax(18.5, a), Y1, az(18.5, a), 0.4, Y2 - Y1 - 0.4, K.white, 12);
  }
  // 楼梯（12 级 × 0.5m，进深 0.5m；都沿半径方向，所以与坐标轴平行）
  stairs(T.x + R1 + 6, T.z, -1, 0, 2.4, 12, 0.5, 0.5, V.concrete);            // 地面 → L1（东）
  stairs(T.x - R1 - 6, T.z, 1, 0, 2.4, 12, 0.5, 0.5, V.concrete);             // 地面 → L1（西，面朝闸门）
  stairs(T.x, T.z + R2 + 6, 0, -1, 2.4, 12, 0.5, 0.5, V.concrete, Y1);        // L1 → L2（南）
  stairs(T.x, T.z - R2 - 6, 0, 1, 2.4, 12, 0.5, 0.5, V.concrete, Y1);         // L1 → L2（北）
  stairs(T.x + RC + 6, T.z, -1, 0, 2.4, 12, 0.5, 0.5, V.concrete, Y2);        // L2 → L3（东）
  stairs(T.x - RC - 6, T.z, 1, 0, 2.4, 12, 0.5, 0.5, V.concrete, Y2);         // L2 → L3（西）
  for (const [x0, z0, x1, z1, y0] of [[T.x + R1 + 6, T.z + 1.3, T.x + R1, T.z + 1.3, 0], [T.x - R1 - 6, T.z - 1.3, T.x - R1, T.z - 1.3, 0], [T.x + 1.3, T.z + R2 + 6, T.x + 1.3, T.z + R2, Y1],
    [T.x - 1.3, T.z - R2 - 6, T.x - 1.3, T.z - R2, Y1], [T.x + RC + 6, T.z - 1.3, T.x + RC, T.z - 1.3, Y2], [T.x - RC - 6, T.z + 1.3, T.x - RC, T.z + 1.3, Y2]])
    { strut([x0, y0 + 1.0, z0], [x1, y0 + 7.0, z1], 0.05, M.fabY, true); }
  // L3：货运电梯的控制台与环形导轨（电梯平台由 addMover 在合并之后创建）
  const CZ = T.z - 6.5;   // 控制台放在东楼梯口北边，不挡路
  box(T.x + 6.2, Y3, CZ, 0.8, 1.1, 1.4, M.darkMetal); box(T.x + 5.79, Y3 + 0.7, CZ, 0.04, 0.35, 1.0, M.glowCy, false);
  ringFace([5.9, Y3 + 0.02], [5.3, Y3 + 0.02], M.fabY);
  sign('货运电梯 · 天穹线', T.x + 6.62, Y3 + 0.75, CZ, 1.3, 0.25, 90, '#ffffff', 'rgba(44,48,56,1)');
  // 南侧货梯（地面 ↔ L1）
  const LIFT = { x: T.x, z: T.z + R1 + 1.3, w: 2.4, d: 2.4, top: Y1 };
  for (const s of [-1, 1]) box(LIFT.x + s * 1.38, 0, LIFT.z + 1.32, 0.14, Y1 + 1.6, 0.14, M.darkMetal);
  box(LIFT.x, Y1 + 1.6, LIFT.z + 1.32, 3.0, 0.2, 0.3, M.darkMetal, false); box(LIFT.x, Y1 + 1.42, LIFT.z + 1.2, 0.6, 0.12, 0.05, M.glowCy, false);
  for (const s of [-1, 1]) { box(LIFT.x + s * (LIFT.w / 2 + 0.06), 0, LIFT.z, 0.1, 0.015, LIFT.d + 0.22, M.orange, false); box(LIFT.x, 0, LIFT.z + s * (LIFT.d / 2 + 0.06), LIFT.w + 0.22, 0.015, 0.1, M.orange, false); }
  // 锚固桩（基座外圈 8 个，也是广场上的掩体）
  for (let k = 0; k < 8; k++) { const a = 22.5 + k * 45, x = ax(R1 + 6, a), z = az(R1 + 6, a); box(x, 0, z, 3, 1.6, 3, V.concrete); box(x, 1.6, z, 2.2, 0.5, 2.2, M.darkMetal); cyl(x, 2.1, z, 0.5, 0.5, 0.3, M.glowCy, 12); }
  sign('天穹升降站 · 锚固基座', T.x - R1 - 0.1, 4.95, T.z + 9, 9, 1.2, -90, '#ffffff', 'rgba(44,48,56,1)');   // 挂在 L1 平台边缘下方

  // ---------- D1 闸门检查口（x 58 ~ 88）----------
  for (const z of [-392.5, -407.5]) { box(70, 0, z, 3, 2.8, 3.4, V.helPanel); box(70, 2.8, z, 3.4, 0.25, 3.8, V.helRed, false); box(71.52, 1.2, z, 0.04, 0.9, 2.2, M.glass, false); }
  sign('赫利俄斯 · 天穹基座检查口', 70, 3.4, -390.78, 5.2, 0.55, 0, '#ffffff', 'rgba(44,48,56,1)');
  jersey(77, -397.5, false); jersey(83, -402.5, false); jersey(64, -386, true); jersey(64, -414, true);
  sandbags(78, -390, 3.5, true); sandbags(78, -410, 3.5, true); crate(62, 0, -420); crate(62.2, 1.3, -420.1); drums(61, -380);
  container(70, -362, true, 2); container(78, -350, true, 1, K.blue); container(68, -440, false, 2); container(76, -460, true);
  floodlight(60, -372); floodlight(60, -428);

  // ---------- D2 西北货场（x 85 ~ 125，z -470 ~ -418）：1 号吊塔、货舱、集装箱 ----------
  const crane1 = towerCrane(104, -447, 42, 38, -0.5);
  pod(93, -428); pod(101, -428); pod(109, -428);
  container(92, -462, true, 3); container(116, -463, true, 2, K.blue); container(124, -450, false, 2); container(88, -444, false);
  crate(113, 0, -440); crate(114.3, 0, -440.2); crate(113.4, 1.3, -440.1); drums(97, -440, K.blue);
  // 西南货场（x 85 ~ 120，z -370 ~ -342）
  container(95, -350, true, 2, V.helPanel); container(108, -346, true, 1, K.yellow); container(111, -360, false);
  { const x = 96, z = -365; box(x, 0.4, z, 9, 2.6, 2.5, K.white, false); box(x + 5.6, 0.4, z, 2.4, 2.9, 2.4, V.helDark, false); addCollider(x - 4.5, 0, z - 1.25, x + 6.8, 3.3, z + 1.25); }   // 货运卡车
  sandbags(88, -378, 3, false); crate(104, 0, -356); crate(105.3, 0, -356.2); jersey(120, -384, false); jersey(120, -416, false);

  // ---------- D4 北侧电容阵列（x 132 ~ 168，z -437 ~ -455）----------
  for (const [x0, z0, x1, z1] of [[131, -436, 168, -436], [131, -456, 168, -456], [131, -436, 131, -446], [168, -436, 168, -448]]) {
    const alongX = z0 === z1, len = Math.abs(alongX ? x1 - x0 : z1 - z0), n = Math.max(1, Math.round(len / 3));
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      pushGeo(new THREE.PlaneGeometry(len / n, 2.4), V.fence, mat4([x0 + (x1 - x0) * (t0 + t1) / 2, 1.2, z0 + (z1 - z0) * (t0 + t1) / 2], [0, alongX ? 0 : 90, 0]));
      cyl(x0 + (x1 - x0) * t0, 0, z0 + (z1 - z0) * t0, 0.06, 0.06, 2.6, M.darkMetal, 6);
    }
    addCollider(Math.min(x0, x1) - 0.05, 0, Math.min(z0, z1) - 0.05, Math.max(x0, x1) + 0.05, 2.4, Math.max(z0, z1) + 0.05);
  }
  for (const z of [-441, -451]) for (const x of [137, 145, 155, 163]) {
    column(x, 0, z, 1.4, 5, K.white, 16); for (const y of [1.2, 2.6, 4.0]) cyl(x, y, z, 1.44, 1.44, 0.25, M.glowCy, 16);
    pushGeo(new THREE.SphereGeometry(1.4, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2), K.white, mat4([x, 5, z]));
  }
  for (const x of [144, 156]) strut([x, 6.2, -446], [x + (T.x - x) * 0.6, Y3 - 2, T.z - RC + 0.3], 0.25, K.pipe, true);   // 母线（从 L1、L2 的路缘上方 1.8m 以上经过）
  sign('天穹 · 储能电容阵列', 149.5, 1.6, -435.9, 6, 0.6, 0, '#ffffff', 'rgba(47,143,138,1)');

  // ---------- D5 东北控制中心（x 177 ~ 195，z -459 ~ -445）与 2 号吊塔 ----------
  { const x = 186, z = -452, w = 18, d = 14, h = 10;
    box(x, 0, z, w, h, d, V.helDark); box(x, h, z, w + 0.3, 0.5, d + 0.3, K.blue, false); box(x, 4, z, w + 0.06, 0.4, d + 0.06, K.blue, false);
    for (const y of [1.4, 5.6]) box(x, y, z + d / 2 + 0.02, w - 2, 1.6, 0.05, M.glass, false);
    box(x - w / 2 - 0.03, 0, z + 2, 0.06, 2.6, 2.2, V.gate, false);
    for (const dx of [-5, 0, 5]) { column(x + dx, h + 0.5, z - 3, 0.08, 6, M.darkMetal, 6, false); box(x + dx, h + 6.3, z - 3, 0.3, 0.3, 0.3, V.redGlow, false); }
    pushGeo(new THREE.SphereGeometry(2, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), K.white, mat4([x + 4, h + 0.5, z + 3]));
    sign('天穹基座 · 控制中心', x, 8.2, z + d / 2 + 0.06, 8, 1.0, 0, '#ffffff', 'rgba(59,95,143,1)');
  }
  const crane2 = towerCrane(197, -418, 38, 34, 2.8);
  container(200, -440, false, 2, K.blue); crate(192, 0, -430); crate(192.2, 1.3, -430.1); drums(202, -398);
  jersey(190, -392, true); sandbags(196, -372, 3, false); container(172, -462, true, 1, K.white);

  // ---------- D6 东南维修机库（x 186 ~ 205，z -368 ~ -346）----------
  { const x0 = 186, x1 = 205, z0 = -368, z1 = -346, h = 9;
    for (const x of [x0, (x0 + x1) / 2, x1]) for (const z of [z0, z1]) box(x, 0, z, 0.5, h, 0.5, M.darkMetal);
    box((x0 + x1) / 2, h, (z0 + z1) / 2, x1 - x0 + 1, 0.6, z1 - z0 + 1, M.orange); box((x0 + x1) / 2, h + 0.6, (z0 + z1) / 2, x1 - x0 + 1.2, 0.2, z1 - z0 + 1.2, M.darkMetal, false);
    box(x1 + 0.3, 0, (z0 + z1) / 2, 0.4, h, z1 - z0, M.orange);                     // 背墙（东）
    box((x0 + x1) / 2, 0, z0 - 0.2, x1 - x0, 3, 0.3, M.orange);                      // 北侧半墙
    sign('维修机库 · 货舱检修', (x0 + x1) / 2, h - 1.2, z1 + 0.28, 8, 1.0, 0, '#ffffff', 'rgba(255,138,42,1)');
    pod(197, -358); box(197, 0, -358, 7, 0.3, 7, K.grate, false);
    crate(190, 0, -364); crate(190.2, 1.3, -364.1); crate(191.5, 0, -364.3); drums(189, -350, K.blue);
  }

  // ---------- 补充掩体（掩体距离热力图里 > 8m 的空地；也用来切断东西 / 南北向的长视线）----------
  // 检查口与西北货场之间
  container(92, -414, true); container(110, -411, false, 2, K.blue); jersey(100, -405, true); sandbags(124, -419, 3, false); drums(87, -421);
  crate(126.5, 0, -431); crate(127.8, 0, -431.2); crate(127, 1.3, -431.1); jersey(104, -392.5, true); crate(90, 0, -388); crate(91.3, 0, -388.2);
  // 基座北侧（L1 与电容阵列之间）
  container(140, -425, true); container(175, -427, false); jersey(156, -421, true); crate(126, 0, -414); drums(166, -431, K.blue);
  // 东侧（2 号吊塔一带）
  container(187, -406, false, 1, K.yellow); crate(203, 0, -412); crate(203.2, 1.3, -412.1); sandbags(181, -440, 3, true); container(181, -386, false); jersey(197, -382, true);
  // 南侧（基座货梯两边、机库前）
  crate(128, 0, -344); crate(129.3, 0, -344.2); container(176, -347, true, 1, K.yellow); jersey(168, -359, true); sandbags(140, -356, 3, false);
  // 北墙内侧一排（切断贴着北墙的东西向长视线）
  crate(134, 0, -467); crate(135.3, 0, -467.2); container(156, -466, true, 1, K.white); crate(202, 0, -466); crate(200.7, 0, -466.2); crate(60, 0, -466);
  // 西南货场与检查口之间
  container(84, -372, false); crate(65, 0, -350); crate(66.3, 0, -350.2);
  // 第二轮（热力图上剩下的红区）
  container(97, -384, true, 1, K.white); sandbags(96, -377, 4, true); crate(106, 0, -402); crate(107.3, 0, -401.8); jersey(89, -397, true);   // 检查口 → 西梯之间
  crate(76, 0, -430); crate(77.3, 0, -430.2); jersey(66, -424, true); crate(73, 0, -378); sandbags(65, -372, 3, true);                       // 闸门两侧
  container(122, -352, false);                                                                                                               // 基座西南
  crate(150, 0, -428); crate(151.3, 0, -428.2); crate(150.4, 1.3, -428.1); drums(145, -416); crate(145, 0, -462);                           // 基座北侧、北墙
  crate(172, 0, -413); crate(173.3, 0, -413.2); crate(172.4, 1.3, -413.1);                                                                   // 基座东北
  container(199, -390, false); crate(201, 0, -450); crate(201.2, 1.3, -450.1); sandbags(201, -428, 3, false);                                // 东侧
  crate(104, 0, -466); crate(105.3, 0, -466.2); crate(104.4, 1.3, -466.1); crate(100, 0, -456);                                              // 西北货场北端

  // ---------- 边界外：北墙、东崖、南侧深谷护栏、远景 ----------
  box(133.5, 0, -471.5, 154, 9, 3, V.helPanel, false); box(133.5, 6.8, -469.98, 154, 0.45, 0.06, V.helRed, false); box(133.5, 9, -471.5, 154.4, 0.4, 3.4, V.helDark, false);
  box(D_EAST + 16, 0, -405, 30, 30, 140, V.rock, false);
  box(D_EAST + 62, 0, -420, 64, 46, 300, V.rock, false); pushGeo(boxGeo(200, 1, 320, 6), V.grass, mat4([D_EAST + 100, -0.5, -420]));   // 东崖背后更高的山体（从高处、从货运电梯上往东看时不会露出空洞）
  for (let z = -560; z < -280; z += R(14, 22)) pushGeo(new THREE.IcosahedronGeometry(R(10, 16), 0), V.rock, mat4([D_EAST + 32 + R(0, 10), R(40, 50), z], [R(0, 90), R(0, 90), R(0, 90)], [1, R(0.6, 1.0), 1]));
  for (let z = -344; z > -470; z -= R(6, 9)) { const r = R(5, 8); pushGeo(new THREE.IcosahedronGeometry(r, 0), V.rock, mat4([D_EAST + 0.6 + r * 0.78, R(3, 24), z], [0, R(0, 90), 0], [1, R(1.2, 1.8), 1])); }
  for (let z = -346; z > -470; z -= R(8, 12)) { const x = D_EAST + R(4, 16), sc = R(1.0, 1.5); cyl(x, 30, z, 0.2 * sc, 0.3 * sc, 2.2 * sc, V.timber, 6); for (let k = 0; k < 3; k++) pushGeo(new THREE.ConeGeometry((2.4 - k * 0.6) * sc, (3.2 - k * 0.5) * sc, 7), k % 2 ? V.pine2 : V.pine, mat4([x, 30 + (2.6 + k * 1.7) * sc, z], [0, R(0, 60), 0])); }
  box((57 + D_EAST) / 2, 0, C_SOUTH - 0.4, D_EAST - 57, 1.0, 0.3, M.fabY, false);
  for (let x = 57.5; x < D_EAST; x += 2.5) box(x, 0, C_SOUTH - 0.4, 0.15, 1.1, 0.35, M.darkMetal, false);
  for (const [x, z, w, d, h] of [[140, -520, 40, 30, 22], [190, -540, 30, 40, 30], [240, -480, 30, 30, 18]]) { box(x, 0, z, w, h, d, V.helDark, false); box(x, h, z, w + 0.4, 0.6, d + 0.4, K.blue, false); }
  for (let i = 0; i < 7; i++) { const a = -0.9 + i * 0.32, r = 380 + rr() * 60, h = 150 + rr() * 60, rb = 90 + rr() * 40; pushGeo(new THREE.ConeGeometry(rb, h, 7), V.farRock, mat4([T.x + Math.cos(a) * r, h / 2 - 30, T.z + Math.sin(a) * r], [0, rr() * 90, 0])); pushGeo(new THREE.ConeGeometry(rb * 0.3 + 1, h * 0.3, 7), V.snowCap, mat4([T.x + Math.cos(a) * r, h - 30 - h * 0.15 + 0.6, T.z + Math.sin(a) * r])); }
  return { LIFT, cranes: [crane1, crane2] };
}

/** D 区合并之后的部分：南侧货梯、L3 货运电梯、近处模式的缆绳；返回每帧动画（吊塔缓慢回转） */
export function zoneDExtras(D: ReturnType<typeof buildZoneD>, withTether = true) {
  const K = kmat();
  addMover({ name: '基座货梯', w: D.LIFT.w, d: D.LIFT.d, stops: [[D.LIFT.x, 0.3, D.LIFT.z], [D.LIFT.x, D.LIFT.top, D.LIFT.z]], mode: 'call', speed: 2.6 });
  // 货运电梯：8 × 8m 平台，缆绳从中间穿过（缆绳是光束，没有碰撞）。第 4 章由任务脚本开动；遭遇战里可以用调试接口试运行
  const cargo = addMover({ name: CARGO.name, w: 8, d: 8, th: 0.5, stops: [[T.x, Y3, T.z], [T.x, CARGO.top, T.z]], mode: 'script', speed: 4, deck: K.grate });   // 18 → 150m，约 50 秒
  const collar = new THREE.Mesh(new THREE.TorusGeometry(2.1, 0.28, 10, 32), M.glowCy); collar.rotation.x = Math.PI / 2; collar.position.y = 0.45; cargo.g.add(collar);
  const housing = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 2.7, 0.7, 32, 1, true), K.pipe); housing.position.y = 0.35; cargo.g.add(housing);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.4, 0.3), K.yellow); p.position.set(sx * 3.8, 1.2, sz * 3.8); cargo.g.add(p); }
  for (const s of [-1, 1]) { const b = new THREE.Mesh(new THREE.BoxGeometry(8, 0.12, 0.12), K.yellow); b.position.set(0, 2.35, s * 3.8); cargo.g.add(b); const c = b.clone(); c.rotation.y = Math.PI / 2; c.position.set(s * 3.8, 2.35, 0); cargo.g.add(c); }
  const animTether = withTether ? addTether(true) : (_dt: number) => {};
  const yaw0 = D.cranes.map(c => c.rotation.y);
  return (dt: number, now: number) => {
    const t = now * 0.001;
    animTether(dt);
    D.cranes.forEach((c, i) => { c.rotation.y = yaw0[i] + Math.sin(t * 0.045 + i * 2) * 0.7; });
    collar.rotation.z += dt * 0.8;
  };
}

/** C–D 地图里 C 区南侧没有 B 区：铁路桥只做远景（C 侧桥头闸门关闭），补上深谷两壁、谷底和对岸的峡谷口 */
function bridgeStub() {
  const V = valleyMats(), K = kmat(), rr = mulberry32(77);
  const R = (a: number, b: number) => a + rr() * (b - a);
  const X0 = 6, X1 = 18, XC = 12, NORTH = -250;
  for (const x of [X0 - 1.6, X1 + 1.6]) { box(x, 0, C_SOUTH + 3, 3.2, 13, 3.4, V.concrete, false); box(x, 13, C_SOUTH + 3, 3.6, 0.5, 3.8, K.rust, false); }
  box(XC, 0, C_SOUTH + 2, X1 - X0, 7, 1.0, V.gate, false); box(XC, 3.5, C_SOUTH + 1.45, X1 - X0, 0.25, 0.06, V.redGlow, false);
  box(XC, 7, C_SOUTH + 3, X1 - X0, 2, 3.4, V.concrete, false);
  sign('封闭', XC, 5.2, C_SOUTH + 1.42, 3, 0.9, 180, '#ff4030');
  box(XC, -1.5, (C_SOUTH + 4 + NORTH) / 2, X1 - X0, 1.5, NORTH - C_SOUTH - 4, V.concrete, false);
  box(XC, 9, (C_SOUTH + 4 + NORTH) / 2, X1 - X0, 0.8, NORTH - C_SOUTH - 4, K.rust, false);
  for (const x of [X0, X1]) { box(x, 9.8, (C_SOUTH + NORTH) / 2, 0.5, 0.5, NORTH - C_SOUTH, K.rust, false); for (let z = C_SOUTH + 4; z < NORTH; z += 8) { box(x, 0, z, 0.45, 9.8, 0.45, K.rust, false); strut([x, 0.3, z], [x, 9.6, z + 8], 0.3, K.rust); } }
  box(XC, -40, -279, 7, 38.5, 5, V.concrete, false); box(XC, -40, -310, 7, 38.5, 5, V.concrete, false);
  box(0, -40, NORTH - 0.6, 600, 40, 1.2, V.rock, false); box(0, -40, C_SOUTH - 1, 600, 40, 2, V.rock, false);
  pushGeo(boxGeo(600, 1, 90, 6), V.rock, mat4([0, -40.5, (C_SOUTH + NORTH) / 2]));
  for (let i = 0; i < 26; i++) pushGeo(new THREE.IcosahedronGeometry(R(3, 8), 0), V.rock, mat4([R(-160, 260), -40 + R(0, 2), R(C_SOUTH + 4, NORTH - 4)], [R(0, 90), R(0, 90), R(0, 90)], [1, R(0.5, 1.0), 1]));
  // 对岸（B 区）：两侧山体 + 峡谷口
  box(-153, 0, NORTH + 40, 294, 30, 80, V.rock, false); box(165, 0, NORTH + 40, 270, 30, 80, V.rock, false);
  pushGeo(boxGeo(36, 1, 80, 6), V.dirt, mat4([12, -0.5, NORTH + 40]));
  for (const x of [X0 - 1.6, X1 + 1.6]) box(x, 0, NORTH + 2.5, 3.2, 13, 3.4, V.concrete, false);
  for (let i = 0; i < 8; i++) pushGeo(new THREE.IcosahedronGeometry(R(4, 7), 0), V.rock, mat4([R(-6, 30), R(4, 20), NORTH + R(10, 70)], [R(0, 90), R(0, 90), R(0, 90)], [1, R(1.4, 2.2), 1]));
}

/** 遭遇战地图「天穹 C–D 区」：反应堆冷却区（东侧闸门打开）+ 升降站基座。从铁路桥北头出发 */
export function buildSkywayCD(): MapDef {
  buildZoneC(true); bridgeStub();
  const D = buildZoneD();
  boundaryWalls(131, 65, 40, -405, 75);   // x ∈ [-56, 206]，z ∈ [-470, -340]
  finalizeLevel(80);
  const animC = zoneCExtras(false), animD = zoneDExtras(D);
  return {
    id: 'skywayCD', name: '天穹 C–D 区',
    playerStart: new V3(12, 0, -346), playerYaw: -0.55,   // 朝北偏东：冷却塔、管廊和东边的缆绳同时入画
    bounds: { x: 131, z: 65, cx: 75, cz: -405 }, airAlt: [7, 22],
    groundSpawns: [], airSpawns: [], waypoints: [],
    spawnDist: [28, 62], hunt: true,
    pickups: [[-8, -360], [44, -360], [-28, -400], [20, -420], [-36, -446], [40, -455], [64, -400], [100, -455], [100, -380], [150, -342.5], [180, -430], [190, -356]],
    waves: [
      { roster: ['guard', 'guard', 'drone', 'guard', 'crawler', 'crawler', 'guard'], maxActive: 4 },
      { roster: ['guard', 'shield', 'rocket', 'drone', 'guard', 'medic', 'mortar', 'guard', 'drone'], maxActive: 5 },
      { roster: ['shield', 'rocket', 'guard', 'crawler', 'crawler', 'crawler', 'phantom', 'drone', 'mortar', 'guard', 'medic', 'guard', 'rocket'], maxActive: 6 },
      { roster: ['shield', 'rocket', 'mortar', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'medic', 'shield', 'rocket', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'shield', 'guard'], maxActive: 7 },
      { roster: ['rocket', 'shield', 'mortar', 'rocket', 'guard', 'phantom', 'medic', 'crawler', 'crawler', 'crawler', 'drone', 'drone', 'shield', 'rocket', 'mortar', 'guard', 'phantom', 'drone', 'shield', 'medic', 'guard'], maxActive: 7 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x3a72c8, skyHor: 0xd4e2ee, skyBot: 0x9aa39a, sunDir: [0.5, 0.58, 0.55], sunColor: 0xfff0d8, sunInt: 3.0, sunGlow: [1.0, 0.85, 0.6],
      hemiSky: 0xc4dcff, hemiGround: 0x8a8a82, hemiInt: 0.6, envGround: 0x8a8a82, envInt: 0.65,
      fog: 0xc6d6e2, fogNear: 80, fogFar: 420, exposure: 1.05, bloom: 0.45, aurora: 0, stars: 0, shadowSize: 42, shadowFollow: true,
    },
    menuCam: { center: new V3(150, 10, -390), radius: 62, height: 30 },
    animate(dt: number, now: number) { animC(dt, now); animD(dt, now); },
  };
}
