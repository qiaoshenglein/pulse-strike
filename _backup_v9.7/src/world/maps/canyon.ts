// 天穹升降站 B 区：峡谷公路（接在 A 区 07 号检查站闸门北侧，z = -80 → -250）+ A–B 连通地图「天穹 A–B 区」
// 峡谷：两侧岩壁 30m，中段向东错开两次（视线被切断），公路随之斜穿
// 主题小区（由南往北，每 25~35m 换一种颜色）：
//   B1 赫利俄斯前进营地（白 / 红）→ B2 废弃车队（黄色油罐车、蓝色大巴）→ B3 塌方落石区（灰岩 + 橙色警示）
//   → B4 3 号养护站（青绿色）→ B5 西崖观察哨（8m 高的崖壁平台，楼梯 + 崖壁升降梯两个入口；下方停着赫利俄斯装甲车）
//   → B6 铁路桥头（锈红色钢桁架桥，上层铁轨 / 下层检修通道，通往 C 区，目前封闭）
import * as THREE from 'three';
import { V3, mat4, mulberry32 } from '../../core/util';
import { M } from '../materials';
import { valleyMats } from '../materials2';
import { pushGeo, boxGeo, box, cyl, column, strut, stairs, platform, crate, addCollider, boundaryWalls, finalizeLevel } from '../level';
import { addMover } from '../movers';
import { sign } from './common';
import { buildZoneA, zoneAExtras, BX } from './outpost';
import type { MapDef } from '../mapdef';

/** 峡谷分段：z 范围与两侧岩壁内表面 x */
const SEGS = [
  { z0: -140, z1: -80, w: -17, e: 17 },
  { z0: -170, z1: -140, w: -12, e: 24 },
  { z0: -250, z1: -170, w: -6, e: 30 },
];
const CLIFF = 30, NORTH = -250;
/** C 区南缘（深谷北岸）：铁路桥北端 */
export const C_SOUTH = -340;

let CM: any = null;
const cmat = () => (CM ||= {
  gravel: new THREE.MeshStandardMaterial({ color: 0x8b8274, roughness: 0.95 }),
  tanker: new THREE.MeshStandardMaterial({ color: 0xf2b51b, metalness: 0.4, roughness: 0.4 }),
  bus: new THREE.MeshStandardMaterial({ color: 0x2f5f9e, metalness: 0.2, roughness: 0.5 }),
  steel: new THREE.MeshStandardMaterial({ color: 0xa8432a, metalness: 0.55, roughness: 0.45 }),
  tire: new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.95 }),
  camo: new THREE.MeshStandardMaterial({ color: 0x5b6342, roughness: 0.95, side: THREE.DoubleSide }),
  ravine: new THREE.MeshStandardMaterial({ color: 0x5a5e66, roughness: 1 }),
});

/** B 区几何（合并之前的部分）；返回崖壁升降梯的参数
 *  bridgeOpen：铁路桥通往 C 区（B–C 地图）；southCap：南端没有 A 区时补上检查站背面和岩壁（B–C 地图） */
export function buildZoneB(bridgeOpen = false, southCap = false) {
  const V = valleyMats(), C = cmat(), rr = mulberry32(915);
  const R = (a: number, b: number) => a + rr() * (b - a);

  // ---------- 地面与公路 ----------
  box(6.5, 0, -165.5, 49, 0.03, 171, C.gravel, false);                              // 峡谷碎石地面（盖在 A 区草地上，高 3cm 防止闪烁）
  pushGeo(boxGeo(260, 1, 200, 6), V.rock, mat4([10, -40.5, -350]));              // 北端深谷谷底
  box(0, 0, -110, 10, 0.05, 60, V.asphalt, false);
  box(6, 0, -155, 10, 0.05, 32.4, V.asphalt, false, [0, -21.8, 0]);              // 斜穿错台的路段
  box(12, 0, -210, 10, 0.05, 80, V.asphalt, false);
  for (const [x, z0, z1] of [[-4.6, -80, -140], [4.6, -80, -140], [7.4, -170, -246], [16.6, -170, -246]]) box(x, 0, (z0 + z1) / 2, 0.15, 0.06, z1 - z0, M.fabY, false);

  // ---------- 岩壁：碰撞体 + 可见岩体（内表面向里退 0.6m）+ 表面凸起 + 崖顶松树和巨石 ----------
  const face = (x: number, z0: number, z1: number, dir: number) => {   // dir：+1 = 西壁（岩体在 -x 侧），-1 = 东壁
    for (let z = z1 - 3; z > z0 + 2; z -= R(5.5, 8)) {
      const r = R(5, 8), y = R(3, CLIFF - 4);
      pushGeo(new THREE.IcosahedronGeometry(r, 0), V.rock, mat4([x - dir * (0.6 + r * 0.78), y, z], [0, R(0, 90), 0], [1, R(1.2, 1.8), 1]));
    }
  };
  for (const s of SEGS) {
    addCollider(-BX - 2, 0, s.z0, s.w, CLIFF, s.z1); addCollider(s.e, 0, s.z0, BX + 2, CLIFF, s.z1);
    box((-BX - 2 + s.w - 0.6) / 2, 0, (s.z0 + s.z1) / 2, s.w - 0.6 + BX + 2, CLIFF, s.z1 - s.z0, V.rock, false);
    box((s.e + 0.6 + BX + 2) / 2, 0, (s.z0 + s.z1) / 2, BX + 2 - s.e - 0.6, CLIFF, s.z1 - s.z0, V.rock, false);
    face(s.w, s.z0, s.z1, 1); face(s.e, s.z0, s.z1, -1);
  }
  // 错台处的横向岩面
  for (const [x0, x1, z] of [[-17, -12, -140], [17, 24, -140], [-12, -6, -170], [24, 30, -170]]) pushGeo(new THREE.IcosahedronGeometry(4.5, 0), V.rock, mat4([(x0 + x1) / 2, R(6, 18), z + (x0 < 0 ? -3.6 : 3.6)], [0, R(0, 90), 0], [1, 2.2, 1]));
  for (let z = -86; z > NORTH - 40; z -= R(7, 12)) for (const s of [-1, 1]) {   // 崖顶
    const seg = SEGS.find(g => z >= g.z0 && z <= g.z1) || SEGS[2], ex = s < 0 ? seg.w : seg.e;
    const x = ex + s * R(3, 14);
    if (rr() < 0.6) { const sc = R(1.0, 1.5); cyl(x, CLIFF, z, 0.2 * sc, 0.3 * sc, 2.2 * sc, V.timber, 6); for (let k = 0; k < 3; k++) pushGeo(new THREE.ConeGeometry((2.4 - k * 0.6) * sc, (3.2 - k * 0.5) * sc, 7), k % 2 ? V.pine2 : V.pine, mat4([x, CLIFF + (2.6 + k * 1.7) * sc, z], [0, R(0, 60), 0])); }
    else pushGeo(new THREE.IcosahedronGeometry(R(3, 6), 0), V.rock, mat4([x + s * 3, CLIFF + R(0, 2), z], [R(0, 90), R(0, 90), R(0, 90)], [1, R(0.8, 1.4), 1]));
  }
  // 北端深谷：两侧岩壁继续向北延伸（只是外观），谷底在 -40m
  if (!bridgeOpen) {   // 开放时改成东西向的深谷（见 B6），北面远山也不要（会压到 C 区）
    for (const [x0, x1] of [[-BX - 2, SEGS[2].w - 0.6], [SEGS[2].e + 0.6, BX + 2]]) box((x0 + x1) / 2, -40, NORTH - 60, x1 - x0, CLIFF + 40, 120, V.rock, false);
    box(12, -40, NORTH - 0.6, SEGS[2].e - SEGS[2].w, 40, 1.2, V.rock, false);     // 崖边断面
  }
  for (let i = 0; i < 6; i++) { const a = -Math.PI / 2 + (i - 2.5) * 0.32, r = 420 + rr() * 80, h = 140 + rr() * 60, rb = 90 + rr() * 40; if (bridgeOpen) { rr(); continue; } pushGeo(new THREE.ConeGeometry(rb, h, 7), V.farRock, mat4([Math.cos(a) * r + 10, h / 2 - 30, Math.sin(a) * r - 120], [0, rr() * 90, 0])); pushGeo(new THREE.ConeGeometry(rb * 0.3 + 1, h * 0.3, 7), V.snowCap, mat4([Math.cos(a) * r + 10, h - 30 - h * 0.15 + 0.6, Math.sin(a) * r - 120])); }

  // ---------- 通用小件 ----------
  const sandbags = (x: number, z: number, len: number, alongX: boolean, h = 1.1) => {
    box(x, 0, z, alongX ? len : 0.9, h, alongX ? 0.9 : len, V.sandbag);
    box(x, h, z, alongX ? len - 0.3 : 0.7, 0.16, alongX ? 0.7 : len - 0.3, V.sandbag, false);
  };
  const jersey = (x: number, z: number, alongX: boolean) => {
    box(x, 0, z, alongX ? 3.2 : 0.7, 0.95, alongX ? 0.7 : 3.2, V.concrete);
    box(x, 0.55, z, alongX ? 3.22 : 0.72, 0.16, alongX ? 0.72 : 3.22, V.helRed, false);
  };
  const container = (x: number, z: number, alongX: boolean, stack = 1, len = 6.1) => {
    const w = alongX ? len : 2.44, d = alongX ? 2.44 : len;
    for (let k = 0; k < stack; k++) { box(x, k * 2.6, z, w, 2.6, d, V.helPanel, false); box(x, k * 2.6 + 1.9, z, w + 0.04, 0.35, d + 0.04, V.helRed, false); }
    addCollider(x - w / 2, 0, z - d / 2, x + w / 2, stack * 2.6, z + d / 2);
  };
  const wheels = (x: number, z: number, alongX: boolean, xs: number[], half: number, r = 0.5) => {
    for (const a of xs) for (const s of [-1, 1]) cyl(x + (alongX ? a : s * half), r - 0.2, z + (alongX ? s * half : a), r, r, 0.35, C.tire, 10, alongX ? [90, 0, 0] : [0, 0, 90]);
  };
  const car = (x: number, z: number, alongX: boolean, mat: THREE.Material) => {
    const w = alongX ? 4.4 : 1.9, d = alongX ? 1.9 : 4.4;
    box(x, 0.32, z, w, 0.85, d, mat, false); box(x, 1.17, z, alongX ? 2.4 : 1.7, 0.75, alongX ? 1.7 : 2.4, M.darkMetal, false);
    wheels(x, z, alongX, [-1.4, 1.4], 0.9, 0.34);
    addCollider(x - w / 2, 0, z - d / 2, x + w / 2, 1.9, z + d / 2);
  };
  const drums = (x: number, z: number, mat: THREE.Material = V.fuelRed) => { for (const [dx, dz] of [[0, 0], [0.75, 0.2], [0.3, 0.8]]) cyl(x + dx, 0, z + dz, 0.38, 0.38, 1.15, mat, 12); addCollider(x - 0.4, 0, z - 0.4, x + 1.15, 1.15, z + 1.2); };
  const cone = (x: number, z: number) => { cyl(x, 0, z, 0.06, 0.26, 0.75, M.orange, 10); box(x, 0, z, 0.55, 0.05, 0.55, M.darkMetal, false); };
  const boulder = (x: number, z: number, r: number) => {   // 碰撞体取 0.78r（二十面体最内侧约 0.79r），视觉略大于碰撞体
    pushGeo(new THREE.IcosahedronGeometry(r, 0), V.rock, mat4([x, r * 0.55, z], [R(0, 40), R(0, 90), R(0, 40)]));
    const k = r * 0.72; addCollider(x - k, 0, z - k, x + k, r * 1.3, z + k);
  };
  const floodlight = (x: number, z: number) => {
    column(x, 0, z, 0.18, 7, M.darkMetal, 8); box(x, 7, z, 1.8, 0.25, 0.6, M.darkMetal, false);
    for (const d of [-0.5, 0.5]) box(x + d, 6.7, z, 0.5, 0.4, 0.4, M.lamp, false);
  };

  // ---------- B1 赫利俄斯前进营地（z -80 ~ -110）----------
  container(-12, -90, false, 2); container(12.5, -86, true); container(13, -101, false, 2); container(-6, -108, true);
  { const x = -11, z = -100; box(x, 0, z, 7, 3, 4.5, V.helPanel); box(x, 3, z, 7.4, 0.25, 4.9, V.helRed, false); box(x + 3.52, 1.2, z, 0.05, 0.9, 2.6, M.glass, false); }
  { const x = -15, z = -94.5; column(x, 0, z, 0.22, 18, M.darkMetal, 8); for (const y of [6, 12]) box(x, y, z, 2.2, 0.12, 0.12, M.darkMetal, false); box(x, 18, z, 0.35, 0.35, 0.35, V.redGlow, false); for (const s of [-1, 1]) strut([x, 17, z], [x + s * 4, 0, z - 2], 0.03, M.darkMetal, true); }
  sandbags(-3, -92, 4, true); sandbags(4, -97, 3.5, true); sandbags(-1.5, -104, 0.9, false); sandbags(8, -108, 3, true);
  jersey(-6.5, -85, true); jersey(6, -92, false); jersey(1, -113, true);
  floodlight(15.5, -93); floodlight(-15.5, -106);
  drums(9.5, -95.5); crate(-8.8, 0, -95); crate(-8.6, 1.3, -95.1);
  sign('赫利俄斯 · 前进营地 B1', -7.48, 2.2, -100, 3.8, 0.5, 90, '#ffffff', 'rgba(44,48,56,1)');

  // ---------- B2 废弃车队（z -110 ~ -140）----------
  { // 半挂卡车（沿路，车头朝北）
    const x = -2.5, z0 = -112;
    box(x, 1.1, z0 - 6.1, 2.44, 2.6, 12.2, V.helPanel, false); box(x, 3.0, z0 - 6.1, 2.48, 0.35, 12.24, V.helRed, false);
    box(x, 0.8, z0 - 6.1, 2.3, 0.3, 12.2, M.darkMetal, false); box(x, 0.4, z0 - 13.6, 2.5, 2.8, 2.6, V.helDark, false); box(x, 2.1, z0 - 14.9, 2.2, 0.8, 0.05, M.glass, false);
    wheels(x, z0 - 6.1, false, [4.5, 3.2, -3.5, -7.5], 1.05);
    addCollider(x - 1.25, 0, z0 - 14.95, x + 1.25, 3.7, z0);
  }
  { // 横在路上的油罐车（车头折向东北）
    const z = -130; cyl(6, 1.75, z, 1.3, 1.3, 10, C.tanker, 16, [0, 0, 90]); for (const x of [1.4, 10.6]) cyl(x, 1.75, z, 1.32, 1.32, 0.15, M.darkMetal, 16, [0, 0, 90]);
    box(6, 0.5, z, 10, 0.3, 1.8, M.darkMetal, false); wheels(6, z, true, [-3.5, -2.2, 3.4], 0.9);
    box(12.6, 0.4, z - 1.6, 2.4, 2.7, 2.6, V.helDark, false, [0, 30, 0]);
    addCollider(1, 0, z - 1.3, 11.2, 3.05, z + 1.3); addCollider(11.2, 0, z - 3.2, 14, 3.0, z - 0.2);
  }
  { // 停在西侧路肩的大巴
    const x = -12, z = -121.5;
    box(x, 0.4, z, 2.5, 2.8, 11, C.bus, false); box(x, 1.9, z, 2.55, 0.8, 10.6, M.glass, false); box(x, 3.2, z, 2.3, 0.15, 10.8, M.darkMetal, false);
    wheels(x, z, false, [-3.6, 3.6], 1.1);
    addCollider(x - 1.25, 0, z - 5.5, x + 1.25, 3.25, z + 5.5);
  }
  car(8, -116, false, M.shutter); car(-8, -135, true, C.bus); car(13.5, -121, false, M.darkMetal); car(3, -138, true, V.fuelRed);
  sandbags(-14.5, -112.5, 3, true); crate(9.5, 0, -125); crate(10.8, 0, -124.7); drums(-9, -128, C.tanker);
  // 漏油（地面贴片）
  box(4.5, 0, -133.5, 7, 0.06, 3.2, M.darkMetal, false);

  // ---------- B3 塌方落石区（z -140 ~ -170）----------
  boulder(6, -152, 4.5); boulder(-5, -160, 3.2); boulder(17, -162, 3.6); boulder(-8, -146, 2.6); boulder(19.5, -147, 2.4);
  boulder(1, -166, 1.6); boulder(12, -144, 1.4); boulder(-1.5, -150, 1.2); boulder(22, -155, 1.5); boulder(9.5, -160, 1.3);
  car(10.5, -156.5, true, V.prism);   // 被落石压扁的车（车顶压低）
  box(10.5, 1.3, -156.5, 3.6, 0.2, 1.6, M.darkMetal, false, [0, 0, 8]);
  for (const [x, z] of [[-3, -142], [-1, -142.6], [1, -143.2], [14, -168], [16, -168.6], [5, -146.5]]) cone(x, z);
  for (const [x, z] of [[-9.5, -141.5], [21, -166.5]]) { box(x, 0, z, 3, 0.9, 0.3, M.orange); for (let k = 0; k < 3; k++) box(x - 1 + k, 0.45, z, 0.5, 0.2, 0.32, M.fabY, false); }
  cyl(-10.5, 0, -152, 0.06, 0.06, 2.6, M.darkMetal, 6); sign('⚠ 注意落石', -10.5, 2.3, -151.94, 2.2, 0.7, 0, '#2a2a2a', 'rgba(242,181,27,1)');
  sign('⚠ 注意落石', -10.5, 2.3, -152.06, 2.2, 0.7, 180, '#2a2a2a', 'rgba(242,181,27,1)');

  // ---------- B4 3 号养护站（z -170 ~ -195，东侧）----------
  { const x = 25.5, z = -181, w = 9, d = 14, h = 6;
    box(x, 0, z, w, h, d, V.concrete); box(x, h, z, w + 0.3, 0.4, d + 0.3, M.shutter, false); box(x, 3.6, z, w + 0.06, 0.4, d + 0.06, M.shutter, false);
    box(x - w / 2 - 0.03, 0, z + 2.5, 0.06, 4.2, 5, V.gate, false); box(x - w / 2 - 0.03, 0, z - 4.5, 0.06, 2.3, 1.2, M.wood, false);
    for (const dz of [-1.8, -6]) box(x - w / 2 - 0.04, 1.4, z + dz, 0.05, 1.2, 1.6, M.glass, false);
    sign('峡谷公路 · 3 号养护站', x - w / 2 - 0.06, 5.0, z, 6, 0.8, -90, '#ffffff', 'rgba(47,143,138,1)');
  }
  { // 拖车（吊臂指向养护站）
    const x = 13, z = -179;
    box(x, 0.4, z + 2.8, 2.4, 2.6, 2.6, M.shutter, false); box(x, 0.8, z - 1.2, 2.3, 0.6, 6, M.darkMetal, false); box(x, 1.4, z - 1.2, 2.4, 0.8, 6, M.fabY, false);
    strut([x, 2.2, z - 1], [x, 5.2, z - 5], 0.25, M.fabY); strut([x, 5.2, z - 5], [x, 2.4, z - 6.2], 0.02, M.darkMetal, true);
    wheels(x, z, false, [2.8, -2, -3.4], 1.05);
    addCollider(x - 1.2, 0, z - 4.2, x + 1.2, 3.0, z + 4.1);
  }
  for (const [x, z] of [[19.5, -192], [3.5, -186], [4.6, -185.8]]) { for (let k = 0; k < 4; k++) cyl(x, k * 0.32, z, 0.42, 0.42, 0.3, C.tire, 14); addCollider(x - 0.42, 0, z - 0.42, x + 0.42, 1.28, z + 0.42); }
  drums(19.8, -174.5, M.shutter); crate(8, 0, -191); crate(8.2, 1.3, -191.1); crate(9.4, 0, -191.2);
  sandbags(16, -195, 4, true); jersey(5, -176, true);

  // ---------- B5 西崖观察哨（崖壁平台 y = 8，z -191 ~ -222）+ 下方赫利俄斯车队 ----------
  const LY = 8, LZ0 = -191, LZ1 = -222, LX0 = SEGS[2].w, LX1 = -1;
  platform((LX0 + LX1) / 2, LY, (LZ0 + LZ1) / 2, LX1 - LX0, LZ0 - LZ1, V.concrete, M.darkMetal, 0.4);
  for (const z of [-199, -206.5, -214]) box(LX1 - 0.2, 0, z, 0.3, LY - 0.4, 0.3, M.darkMetal);
  for (const z of [-196, -204, -212, -219]) strut([LX1 - 0.2, LY - 0.4, z], [LX0 + 0.1, LY - 3.2, z], 0.18, M.darkMetal);   // 斜撑（进岩壁）
  for (const [z0, z1] of [[-192.2, -199], [-200.8, -208], [-209.8, -216], [-217.8, -221.5]]) { const z = (z0 + z1) / 2, l = z0 - z1; box(LX1 - 0.3, LY, z, 0.6, 0.9, l, V.sandbag); box(LX1 - 0.3, LY + 0.9, z, 0.45, 0.14, l - 0.2, V.sandbag, false); }
  box(-5.4, LY, LZ1 + 0.3, 1.2, 0.9, 0.3, V.sandbag); box(-1.6, LY, LZ1 + 0.3, 1.2, 0.9, 0.3, V.sandbag);   // 北端护墙（中间 2.6m 是升降梯口）
  pushGeo(new THREE.PlaneGeometry(5, 9), C.camo, mat4([(LX0 + LX1) / 2, LY + 2.7, -206], [90, 0, 0]));   // 伪装网
  for (const [dx, z] of [[-2.3, -201.5], [2.3, -201.5], [-2.3, -210.5], [2.3, -210.5]]) cyl((LX0 + LX1) / 2 + dx, LY, z, 0.05, 0.05, 2.7, V.timber, 6);
  box(-4.4, LY, -213, 1.2, 0.9, 0.9, M.crate); box(-4.6, LY, -197, 1.0, 1.1, 1.6, V.helDark);
  sign('西崖观察哨', LX0 + 0.06, LY + 2.0, -195, 3, 0.6, 90, '#ffffff', 'rgba(64,96,138,1)');
  // 入口①：沿岩壁的钢楼梯（16 级 × 0.5m，从 z = -178 向北升到 -190.8）
  stairs(LX0 + 0.9, -178, 0, -1, 1.8, 16, 0.5, 0.8, M.darkMetal);
  strut([LX0 + 1.85, 1.0, -178], [LX0 + 1.85, LY + 1.0, -190.8], 0.05, M.fabY, true); strut([LX0 + 1.85, 0.5, -178], [LX0 + 1.85, LY + 0.5, -190.8], 0.035, M.fabY, true);
  // 入口②：崖壁升降梯（平台由 addMover 在合并之后创建）
  const LIFT = { x: -3.5, z: -223.4, w: 2.0, d: 2.4, top: LY };
  for (const s of [-1, 1]) box(LX0 + 0.07, 0, LIFT.z + s * 1.38, 0.14, LY + 1.4, 0.14, M.darkMetal);
  box(LX0 + 0.2, LY + 1.4, LIFT.z, 0.4, 0.2, 3.0, M.darkMetal, false); box(LX0 + 0.12, LY + 1.2, LIFT.z, 0.05, 0.12, 0.6, M.glowCy, false);
  for (const s of [-1, 1]) { box(LIFT.x + s * (LIFT.w / 2 + 0.06), 0, LIFT.z, 0.1, 0.015, LIFT.d + 0.22, M.orange, false); box(LIFT.x, 0, LIFT.z + s * (LIFT.d / 2 + 0.06), LIFT.w + 0.22, 0.015, 0.1, M.orange, false); }
  // 平台下方 / 对面：赫利俄斯装甲车与物资
  const apc = (x: number, z: number) => {
    box(x, 0.6, z, 3, 2.0, 6.4, V.helDark, false); box(x, 2.6, z + 0.6, 2.2, 0.7, 3.6, V.helDark, false); box(x, 2.0, z, 3.04, 0.25, 6.44, V.helRed, false);
    box(x, 3.3, z + 1, 0.3, 0.3, 2.4, M.darkMetal, false); wheels(x, z, false, [-2.2, 0, 2.2], 1.4, 0.6);
    addCollider(x - 1.55, 0, z - 3.2, x + 1.55, 3.3, z + 3.2);
  };
  apc(23, -201); apc(25.5, -216); container(24.5, -231, false); container(-1.5, -236, true);
  jersey(9, -204, true); jersey(15.5, -211, false); sandbags(11, -219, 3.5, true); sandbags(2.5, -212, 0.9, false); crate(4.5, 0, -196); drums(14.5, -197);
  floodlight(28.5, -208); floodlight(5, -228);
  { // 烧毁的赫利俄斯运兵车（B5 路中央，热力图里 > 8m 的空地）
    const x = 12, z = -212; box(x, 0.5, z, 2.6, 2.2, 7, M.darkMetal, false); box(x, 2.7, z - 2, 2.4, 0.5, 2.4, V.helDark, false); wheels(x, z, false, [-2.4, 2.4], 1.2, 0.55);
    addCollider(x - 1.3, 0, z - 3.5, x + 1.3, 2.7, z + 3.5);
  }
  jersey(12, -236, true); sandbags(7.5, -231, 3, true); crate(17, 0, -232); crate(16.8, 1.3, -232.1);

  // ---------- B6 铁路桥头（z -225 ~ -250）：钢桁架桥向北跨过深谷，上层铁轨 / 下层检修通道 ----------
  // bridgeOpen=false：通往 C 区的闸门关闭，桥只是远景（A–B 地图）
  // bridgeOpen=true ：两层都能走（B–C 地图）。下层桥面顶面 y = 0（与地面齐平）；上层桥面顶面 y = 9.8，两端各有一道楼梯（只有玩家能上去：地面敌人不爬楼梯）
  { const X0 = 6, X1 = 18, XC = (X0 + X1) / 2, ZS = NORTH + 3, ZE = bridgeOpen ? C_SOUTH - 2 : NORTH - 120;
    const UZS = bridgeOpen ? NORTH + 6 : ZS;   // 开放时上层桥面向南伸到桥头堡前面（z = -244），接东侧楼梯的平台
    box(XC, 0, NORTH + 4, X1 - X0 + 4, 0.06, 8, V.concrete, false);                       // 桥头路面
    box(XC, -1.5, (ZS + ZE) / 2, X1 - X0, 1.5, ZS - ZE, V.concrete, false);               // 下层桥面（检修通道）
    box(XC, 9, (UZS + ZE) / 2, X1 - X0, 0.8, UZS - ZE, C.steel, bridgeOpen);              // 上层桥面（铁轨）
    for (const dx of [-1.6, 1.6]) for (const off of [-2.5, 2.5]) box(XC + off + dx * 0.45, 9.8, (UZS + ZE) / 2, 0.15, 0.15, UZS - ZE, M.darkMetal, false);
    for (const x of [X0, X1]) {
      box(x, 0, (ZS + ZE) / 2, 0.5, 0.5, ZS - ZE, C.steel, false); box(x, 9.8, (ZS + ZE) / 2, 0.5, 0.5, ZS - ZE, C.steel, false);
      for (let z = ZS; z > ZE; z -= 8) { box(x, 0, z, 0.45, 9.8, 0.45, C.steel, false); strut([x, 0.3, z], [x, 9.6, z - 8], 0.3, C.steel); }
    }
    for (let z = ZS; z > ZE; z -= 8) strut([X0, 9.8, z], [X1, 9.8, z - 8], 0.25, C.steel);
    for (const z of bridgeOpen ? [NORTH - 30, NORTH - 61] : [NORTH - 30, NORTH - 70, NORTH - 110]) box(XC, -40, z, 7, 38.5, 5, V.concrete, false);   // 桥墩
    // 桥头堡
    for (const x of [X0 - 1.6, X1 + 1.6]) { box(x, 0, NORTH + 2.5, 3.2, 13, 3.4, V.concrete); box(x, 13, NORTH + 2.5, 3.6, 0.5, 3.8, C.steel, false); }
    box(XC, 7, NORTH + 2.5, X1 - X0, 2, 3.4, V.concrete, false);
    sign('C 区 · 反应堆冷却区', XC, 8, NORTH + 4.22, 8, 1.0, 0, '#ffffff', 'rgba(216,56,47,1)');
    if (!bridgeOpen) {   // 两层闸门都关着
      box(XC, 0, NORTH + 2.2, X1 - X0, 7, 1.0, V.gate); box(XC, 3.5, NORTH + 2.75, X1 - X0, 0.25, 0.06, V.redGlow, false);
      box(XC, 9.8, NORTH + 2.2, X1 - X0, 3, 0.8, V.gate, false);
      sign('封闭', XC, 5.2, NORTH + 2.72, 3, 0.9, 0, '#ff4030');
    } else {
      // 深谷封住：物理地面在 y = 0，不封的话能在谷上空走；桁架内侧 0.25m 一起算进去，正好盖住竖杆
      addCollider(-BX - 2, 0, C_SOUTH, X0 + 0.25, 40, NORTH); addCollider(X1 - 0.25, 0, C_SOUTH, BX + 2, 40, NORTH);
      // 上层入口（B 侧）：东侧钢楼梯 20 级 × 0.49m（z -229.6 → -244.6）+ 平台（在东桥头堡南面，z -245.7 ~ -244，接上层桥面）
      stairs(22.3, -229.6, 0, -1, 1.8, 20, 0.49, 0.75, M.darkMetal);
      box(20.6, 9.5, -244.85, 5.2, 0.3, 1.7, M.darkMetal);
      box(23.0, 0, -245.4, 0.25, 9.5, 0.25, M.darkMetal);
      strut([23.25, 1.0, -229.6], [23.25, 10.8, -244.6], 0.05, M.fabY, true); strut([23.25, 0.5, -229.6], [23.25, 10.3, -244.6], 0.035, M.fabY, true);
      box(XC, 9.8, -244.4, 3.6, 0.9, 0.5, M.fabY, false);                               // 车挡
      // 上层：停着的货运列车（3 节平车 + 集装箱），列车两侧各留 4.4m 通道
      const wagon = (z: number, mat: THREE.Material) => {
        box(XC, 9.8, z, 2.6, 1.0, 12.4, M.darkMetal, false); box(XC, 10.8, z, 2.44, 2.6, 12.2, mat, false); box(XC, 12.7, z, 2.48, 0.35, 12.24, V.helRed, false);
        addCollider(XC - 1.3, 9.8, z - 6.2, XC + 1.3, 13.4, z + 6.2);
      };
      wagon(-268, V.helPanel); wagon(-284, C.bus); wagon(-312, C.tanker);
      crate(8, 9.8, -298); crate(16.5, 9.8, -326); crate(16.3, 11.1, -326.1); crate(8.2, 9.8, -260);
      // 下层：检修轨道车、信号亭、器材
      box(9.2, 0, -278, 2.2, 1.6, 4.2, M.fabY); box(9.2, 1.6, -278, 1.6, 0.9, 1.8, M.darkMetal, false);
      { const x = 15.6, z = -300; box(x, 0, z, 3, 2.6, 3.4, M.shutter); box(x, 2.6, z, 3.4, 0.25, 3.8, M.darkMetal, false); box(x - 1.52, 1.2, z, 0.04, 0.8, 1.6, M.glass, false); }
      crate(8, 0, -318); crate(8.2, 1.3, -318.1); crate(16.4, 0, -326); drums(9, -292); drums(15.2, -268);
      for (const z of [-312, -332]) { cyl(XC, 0.9, z - 0.5, 0.9, 0.9, 1.0, V.timber, 14, [90, 0, 0]); addCollider(XC - 0.9, 0, z - 0.5, XC + 0.9, 1.8, z + 0.5); }   // 电缆盘
      // C 侧桥头堡
      for (const x of [X0 - 1.6, X1 + 1.6]) { box(x, 0, C_SOUTH + 3, 3.2, 13, 3.4, V.concrete); box(x, 13, C_SOUTH + 3, 3.6, 0.5, 3.8, C.steel, false); }
      box(XC, 7, C_SOUTH + 3, X1 - X0, 2, 3.4, V.concrete, false);
      sign('B 区 · 峡谷公路', XC, 8, C_SOUTH + 1.28, 8, 1.0, 180, '#ffffff', 'rgba(64,96,138,1)');
      for (const x of [X0 + 0.4, X1 - 0.4]) box(x, 0, ZE + 0.5, 0.4, 9, 0.4, C.steel);   // 上层桥面北端立柱
      // 上层入口（C 侧）：平台 + 东侧钢楼梯（从 z = -357 往南升到 -342）
      box(20.6, 9.5, C_SOUTH - 1.1, 5.2, 0.3, 1.8, M.darkMetal);
      box(23.0, 0, C_SOUTH - 0.5, 0.25, 9.5, 0.25, M.darkMetal);
      stairs(22.3, -357, 0, 1, 1.8, 20, 0.49, 0.75, M.darkMetal);
      strut([23.25, 1.0, -357], [23.25, 10.8, -342], 0.05, M.fabY, true); strut([23.25, 0.5, -357], [23.25, 10.3, -342], 0.035, M.fabY, true);
      // 深谷两壁（东西向，伸进雾里）与谷底乱石
      box(0, -40, NORTH - 0.6, 600, 40, 1.2, V.rock, false);
      box(0, -40, C_SOUTH - 1, 600, 40, 2, V.rock, false);
      for (const sx of [-1, 1]) box(sx * 160, 0, NORTH + 40, 200, CLIFF, 80, V.rock, false);   // 峡谷两侧山体继续向东西延伸
      for (let i = 0; i < 26; i++) pushGeo(new THREE.IcosahedronGeometry(R(3, 8), 0), V.rock, mat4([R(-140, 160), -40 + R(0, 2), R(C_SOUTH + 4, NORTH - 4)], [R(0, 90), R(0, 90), R(0, 90)], [1, R(0.5, 1.0), 1]));
    }
  }
  // 崖边护栏（桥以外的北缘）
  for (const [x0, x1] of [[SEGS[2].w, 4.4], [19.6, SEGS[2].e]]) {
    box((x0 + x1) / 2, 0, NORTH + 0.6, x1 - x0, 1.0, 0.3, M.fabY);
    for (let x = x0 + 0.5; x < x1; x += 2.5) box(x, 0, NORTH + 0.6, 0.15, 1.1, 0.35, M.darkMetal, false);
  }
  jersey(2, -243, true); jersey(bridgeOpen ? 26.5 : 22, bridgeOpen ? -239 : -241, false); crate(-3.5, 0, -244); crate(27, 0, -244); crate(27.2, 1.3, -244.1); drums(-2, -240.5);
  if (southCap) {
    // B–C 地图没有 A 区：南端是 07 号检查站的背面（闸门关着），两侧岩壁继续向南伸进雾里
    for (const sx of [-1, 1]) { box(sx * 32, 0, -79.2, 48, 7, 1.6, V.helPanel); box(sx * 32, 5.4, -80.02, 48, 0.45, 0.06, V.helRed, false); box(sx * 9, 0, -79.2, 2, 10, 2.4, V.helDark); }
    box(0, 0, -79.4, 16, 8.4, 1.2, V.gate); box(0, 4.2, -80.02, 16, 0.3, 0.06, V.redGlow, false); box(0, 8.4, -79.2, 20, 1.6, 2.4, V.helDark, false);
    sign('A 区 · 山谷前哨', 0, 9.2, -80.42, 8, 1.1, 180, '#ffffff', 'rgba(44,48,56,1)');
    for (const sx of [-1, 1]) box(sx * (17.6 + (BX + 2 - 17.6) / 2), 0, -55, BX + 2 - 17.6, CLIFF, 50, V.rock, false);
    pushGeo(boxGeo(80, 1, 60, 6), V.grass, mat4([0, -0.5, -50]));
    for (let i = 0; i < 14; i++) { const x = R(-15, 15), z = R(-74, -40), sc = R(1.0, 1.6); cyl(x, 0, z, 0.2 * sc, 0.3 * sc, 2.2 * sc, V.timber, 6); for (let k = 0; k < 3; k++) pushGeo(new THREE.ConeGeometry((2.4 - k * 0.6) * sc, (3.2 - k * 0.5) * sc, 7), k % 2 ? V.pine2 : V.pine, mat4([x, (2.6 + k * 1.7) * sc, z], [0, R(0, 60), 0])); }
  }
  return { LIFT };
}

/** B 区合并之后的部分：崖壁升降梯 */
export function zoneBExtras(LIFT: { x: number; z: number; w: number; d: number; top: number }) {
  addMover({ name: '崖壁升降梯', w: LIFT.w, d: LIFT.d, stops: [[LIFT.x, 0.3, LIFT.z], [LIFT.x, LIFT.top, LIFT.z]], mode: 'call', speed: 2.6 });
}

/** 遭遇战地图「天穹 A–B 区」：山谷前哨（闸门打开）+ 峡谷公路，整体一张地图（还没有分区流式加载） */
export function buildSkyway(): MapDef {
  const A = buildZoneA(true), B = buildZoneB(false, false);
  boundaryWalls(BX, 165, 40, -85);   // z ∈ [-250, 80]
  finalizeLevel(80);
  const animA = zoneAExtras(A.LIFT); zoneBExtras(B.LIFT);
  return {
    id: 'skyway', name: '天穹 A–B 区',
    playerStart: new V3(0, 0, 71), playerYaw: -0.2,
    bounds: { x: BX, z: 165, cz: -85 }, airAlt: [6, 14],
    groundSpawns: [], airSpawns: [], waypoints: [],
    spawnDist: [28, 62], hunt: true,
    pickups: [[-32, 24], [24, 42], [-8, -6], [30, -38], [-40, -55], [12, 64], [-10, -96], [-14, -132], [14, -170], [-3.5, -206], [26, -236]],
    waves: [
      { roster: ['guard', 'guard', 'drone', 'guard', 'crawler', 'crawler', 'guard'], maxActive: 4 },
      { roster: ['guard', 'shield', 'rocket', 'drone', 'guard', 'medic', 'mortar', 'guard', 'drone'], maxActive: 5 },
      { roster: ['shield', 'rocket', 'guard', 'crawler', 'crawler', 'crawler', 'phantom', 'drone', 'mortar', 'guard', 'medic', 'guard', 'rocket'], maxActive: 6 },
      { roster: ['shield', 'rocket', 'mortar', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'medic', 'shield', 'rocket', 'guard', 'phantom', 'crawler', 'crawler', 'drone', 'shield', 'guard'], maxActive: 7 },
      { roster: ['rocket', 'shield', 'mortar', 'rocket', 'guard', 'phantom', 'medic', 'crawler', 'crawler', 'crawler', 'drone', 'shield', 'rocket', 'mortar', 'guard', 'phantom', 'drone', 'shield', 'medic', 'guard'], maxActive: 7 },
    ],
    breakTime: 7,
    atmosphere: {
      skyTop: 0x2f6fd0, skyHor: 0xcfe4f4, skyBot: 0x9fae8a, sunDir: [0.5, 0.58, 0.55], sunColor: 0xfff0d8, sunInt: 3.0, sunGlow: [1.0, 0.85, 0.6],
      hemiSky: 0xc4dcff, hemiGround: 0x7d8a5a, hemiInt: 0.6, envGround: 0x7d8a5a, envInt: 0.65,
      fog: 0xc3d7e6, fogNear: 80, fogFar: 420, exposure: 1.05, bloom: 0.45, aurora: 0, stars: 0, shadowSize: 42, shadowFollow: true,
    },
    menuCam: { center: new V3(2, 8, -60), radius: 58, height: 34 },
    animate(dt: number, now: number) { animA(dt, now); },
  };
}
