// 地图:零点竞技场(PVP 对战专用地图)
// 设计目标:4 人对称/全部位可达,中心高台 + 四个象限掩体群,远/中/近三种交战距离都有合适的掩体节奏。
// 对称方式:围绕中心点 90° 旋转对称(4 个出生点分别在东南西北四个方向的外围,互不可直接对射)。
// 可活动区域:直径约 72m 的圆形场地(略带八边形轮廓,边缘有矮墙防止射出场外)。
import * as THREE from 'three';
import { V3, mat4 } from '../../core/util';
import { M, std } from '../materials';
import { pushGeo, boxGeo, box, cyl, column, strut, stairs, crate, platform, addCollider, finalizeLevel, LV } from '../level';
import { addClouds } from './common';
import type { MapDef } from '../mapdef';

/** 四个出生点(东南西北,离中心约 28m),4 人混战/单人预览用 */
export const ARENA_SPAWNS: { pos: [number, number, number]; yaw: number }[] = [
  { pos: [0, 0, 28], yaw: Math.PI },        // 南,朝北(朝向中心)
  { pos: [28, 0, 0], yaw: -Math.PI / 2 },   // 东,朝西
  { pos: [0, 0, -28], yaw: 0 },             // 北,朝南
  { pos: [-28, 0, 0], yaw: Math.PI / 2 },   // 西,朝东
];
/**
 * 12 人两队出生点(每队 6 个):复用上面四个角(南/东/北/西)现成的掩体结构,不新建几何体——
 * A 队占南+东两个相邻角(座位 0~5),B 队占北+西两个相邻角(座位 6~11),两队的出生区域在场地上
 * 正好是对角的两个象限,中场是主战场。每个角在原出生点角度两侧 ±14° 各摆一个点、再加原角度本身,共 3 个点，半径不变(28m)，
 * 朝向沿用原角的朝心方向(轻微朝向误差不影响玩法)。
 */
const _teamOffsets = [-14, 0, 14];   // 度，每角 3 个点
const cornerSpawns = (baseDeg: number, yaw: number, r = 28) => _teamOffsets.map(off => {
  const a = (baseDeg + off) * Math.PI / 180;
  return { pos: [Math.sin(a) * r, 0, Math.cos(a) * r] as [number, number, number], yaw };
});
export const ARENA_TEAM_SPAWNS: { pos: [number, number, number]; yaw: number }[] = [
  ...cornerSpawns(0, Math.PI),            // A 队·南(座位 0~2)
  ...cornerSpawns(90, -Math.PI / 2),      // A 队·东(座位 3~5)
  ...cornerSpawns(180, 0),                // B 队·北(座位 6~8)
  ...cornerSpawns(270, Math.PI / 2),      // B 队·西(座位 9~11)
];

let ARENA_MAT: any = null;
const mats = () => (ARENA_MAT ||= {
  deck: std({ color: 0x8a94a0, metalness: 0.15, roughness: 0.55 }),
  deckAccent: std({ color: 0x4a5564, metalness: 0.2, roughness: 0.5 }),
  core: std({ color: 0x0b2a30, emissive: 0x58f3ff, emissiveIntensity: 2.8 }),
  teamNone: std({ color: 0xffffff, emissive: 0xff7a1a, emissiveIntensity: 2.2 }),
  rust: std({ color: 0x6b4a36, metalness: 0.3, roughness: 0.75 }),
});

/** 一组四象限对称的掩体墙(90° 旋转四份) */
function quadWalls() {
  const V = mats();
  // 四个方向各放一组呈 L 形的矮墙掩体,距中心约 14~18m,打断中心到出生点的直线
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2;
    const cx = Math.sin(a) * 16, cz = Math.cos(a) * 16;
    // L 形掩体:两段矮墙呈直角
    box(cx, 0, cz, 5.5, 1.3, 0.6, M.darkMetal);
    box(cx - 2.6, 0, cz + 2.0, 0.6, 1.3, 3.4, M.darkMetal);
    // 顶部警示条
    box(cx, 1.35, cz, 5.6, 0.08, 0.7, V.deckAccent, false);
  }
}

/** 中心高台:直径 9m 的圆形平台,四条坡道通向四个方向;台下是空的,可以绕着打 */
function centerStructure() {
  const V = mats();
  const R = 4.5, Y = 2.6;
  // 四根立柱撑住平台
  for (let k = 0; k < 4; k++) { const a = (k + 0.5) * Math.PI / 2; column(Math.sin(a) * 3.2, 0, Math.cos(a) * 3.2, 0.45, Y, M.darkMetal, 14); }
  // 平台本体(圆形近似:16 边多边形盒)
  pushGeo(new THREE.CylinderGeometry(R, R, 0.5, 28), V.deck, mat4([0, Y, 0]));
  pushGeo(new THREE.CylinderGeometry(R + 0.15, R + 0.15, 0.1, 28), V.deckAccent, mat4([0, Y + 0.3, 0]));
  addCollider(-R, Y - 0.25, -R, R, Y + 0.25, R);
  // 中心能量核心(视觉地标,远处可见,帮助玩家辨认方位;不阻挡射线也不挡路——只做视觉,半径小)
  pushGeo(new THREE.OctahedronGeometry(0.7, 0), V.core, mat4([0, Y + 2.4, 0], [0, 0, 0], [1, 1.8, 1]));
  pushGeo(new THREE.TorusGeometry(1.1, 0.04, 8, 36), M.glowCy, mat4([0, Y + 1.3, 0]));
  // 平台边缘矮栏(视觉,不带碰撞,方便跳上跳下)
  for (let k = 0; k < 16; k++) { const a = k / 16 * Math.PI * 2; cyl(Math.sin(a) * R, Y + 0.5, Math.cos(a) * R, 0.04, 0.04, 0.9, M.darkMetal, 6); }
  // 四条坡道(朝向四个出生点方向,角色可以跑上平台或从平台冲下埋伏)
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2, dx = Math.sin(a), dz = Math.cos(a);
    stairs(dx * (R + 0.3), dz * (R + 0.3), dx, dz, 2.6, 9, Y / 9, 0.55, V.deck);
  }
  // 平台下方四个躲藏角落的小掩体(台下阴影区,近战交火用)
  for (let k = 0; k < 4; k++) { const a = (k + 0.5) * Math.PI / 2; box(Math.sin(a) * 2.6, 0, Math.cos(a) * 2.6, 1.0, 1.0, 1.0, V.rust); }
}

/** 四个出生点附近各一个小型掩体结构(集装箱 + 坡道),给刚出生的玩家一个最近的掩体,同时四份完全对称 */
function spawnShelters() {
  const V = mats();
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2, dx = Math.sin(a), dz = Math.cos(a);
    const cx = dx * 24, cz = dz * 24;
    // 朝向中心的凹字形掩体(三面墙,开口朝向场地中央,方便出生后立刻有依托)
    const perp = [dz, -dx];   // 垂直方向
    box(cx + perp[0] * 2.2, 0, cz + perp[1] * 2.2, 0.6, 1.6, 3.0, M.crate);
    box(cx - perp[0] * 2.2, 0, cz - perp[1] * 2.2, 0.6, 1.6, 3.0, M.crate);
    box(cx - dx * 1.6, 0, cz - dz * 1.6, 3.0, 1.6, 0.6, M.crate);
    // 顶部警示灯条(帮助玩家从远处分辨四个出生点方向感)
    box(cx - dx * 1.6, 1.65, cz - dz * 1.6, 3.1, 0.06, 0.7, V.teamNone, false);
    crate(cx + dx * 2.2, 0, cz + dz * 1.0);
  }
}

/** 中距离环状掩体带(半径约 10m,把中心高台和四个出生点连接起来的主要交火环) */
function midRing() {
  const V = mats();
  const spots = [
    [10, 8], [-10, 8], [10, -8], [-10, -8],
    [0, 11], [0, -11], [11, 0], [-11, 0],
  ];
  for (let i = 0; i < spots.length; i++) {
    const [x, z] = spots[i];
    if (i % 2 === 0) { box(x, 0, z, 1.8, 1.2, 1.8, M.darkMetal); box(x, 1.25, z, 1.9, 0.08, 1.9, V.deckAccent, false); }
    else { cyl(x, 0, z, 0.9, 0.9, 1.4, M.crate, 10); addCollider(x - 0.9, 0, z - 0.9, x + 0.9, 1.4, z + 0.9); }
  }
}

/** 远距离狙击点:四个角上各一座小塔(高 4.5m,只有一条楼梯上去,站在上面能看到大半张图) */
function sniperTowers() {
  const V = mats();
  for (let k = 0; k < 4; k++) {
    const a = (k + 0.5) * Math.PI / 2, dx = Math.sin(a), dz = Math.cos(a);
    const cx = dx * 30, cz = dz * 30, Y = 4.5;
    platform(cx, Y, cz, 4, 4, V.deck, M.darkMetal, 0.3);
    box(cx, Y, cz - 1.9, 4, 0.9, 0.2, M.darkMetal); box(cx, Y, cz + 1.9, 4, 0.9, 0.2, M.darkMetal);
    box(cx - 1.9, Y, cz, 0.2, 0.9, 4, M.darkMetal);
    // 开口朝向场地中心,留射界
    stairs(cx + dx * 2, cz + dz * 2, -dx, -dz, 1.6, 8, Y / 8, 0.5, M.darkMetal);
    // 塔顶灯
    box(cx, Y + 0.95, cz, 0.3, 0.3, 0.3, M.lamp, false);
  }
}

/** 场地外圈矮墙(防止射出场外,同时给边路也留一点贴墙走位空间) */
function outerRim() {
  const N = 20, R = 35;
  for (let i = 0; i < N; i++) {
    const a0 = i / N * Math.PI * 2, a1 = (i + 1) / N * Math.PI * 2;
    const x0 = Math.sin(a0) * R, z0 = Math.cos(a0) * R, x1 = Math.sin(a1) * R, z1 = Math.cos(a1) * R;
    strut([x0, 0.9, z0], [x1, 0.9, z1], 1.8, M.stone, false, 0.5);
    addCollider(Math.min(x0, x1) - 0.3, 0, Math.min(z0, z1) - 0.3, Math.max(x0, x1) + 0.3, 1.8, Math.max(z0, z1) + 0.3);
  }
}

export function buildArena(): MapDef {
  LV.aoBound = 36;
  const V = mats();
  // 地面
  pushGeo(boxGeo(90, 1, 90, 6), M.floor, mat4([0, -0.5, 0]));
  pushGeo(new THREE.CylinderGeometry(34.5, 34.5, 0.06, 40), V.deck, mat4([0, 0.03, 0]));
  // 地面上的环形发光导轨(视觉引导,也帮助玩家判断距中心的远近)
  for (const r of [16, 24]) pushGeo(new THREE.TorusGeometry(r, 0.05, 6, 48), M.glowCy, mat4([0, 0.07, 0], [90, 0, 0]));

  centerStructure();
  quadWalls();
  midRing();
  spawnShelters();
  sniperTowers();
  outerRim();

  // 远景:环形悬浮山(纯背景,无碰撞)
  for (let i = 0; i < 10; i++) {
    const a = i / 10 * Math.PI * 2 + 0.2, r = 160 + (i % 3) * 30, h = 50 + (i % 4) * 18;
    pushGeo(new THREE.ConeGeometry(50 + (i % 3) * 14, h, 6), M.far, mat4([Math.sin(a) * r, h / 2 - 6, Math.cos(a) * r], [0, a * 40, 0]));
  }

  finalizeLevel(60);
  const animClouds = addClouds(10, 0xfff0e0, 0.6, 110, 170);

  const spawns = ARENA_SPAWNS.map(s => new V3(...s.pos));
  return {
    id: 'arena', name: '零点竞技场',
    playerStart: new V3(0, 0, 28), playerYaw: Math.PI,
    bounds: { x: 34, z: 34 }, airAlt: [5, 11],
    groundSpawns: spawns, airSpawns: [new V3(0, 8, 0)], waypoints: spawns.concat([new V3(0, 2.6, 0)]),
    spawnDist: [10, 999], hunt: false,
    pickups: [[14, 0], [-14, 0], [0, 14], [0, -14]],
    waves: [{ roster: [], maxActive: 0 }],   // PVP:不生成 AI 敌人,敌人全部来自其他玩家
    breakTime: 0,
    atmosphere: {
      skyTop: 0x3a4f8c, skyHor: 0xe8a26a, skyBot: 0x2a2436, sunDir: [-0.4, 0.42, 0.6], sunColor: 0xffb878, sunInt: 2.6, sunGlow: [1.0, 0.6, 0.35],
      hemiSky: 0x6a7fc0, hemiGround: 0x3a3048, hemiInt: 0.55, envGround: 0x3a3048, envInt: 0.6,
      fog: 0x5a5a78, fogNear: 60, fogFar: 300, exposure: 1.08, bloom: 0.5, aurora: 0, stars: 0.3, shadowSize: 40, shadowFollow: true,
    },
    menuCam: { center: new V3(0, 5, 0), radius: 34, height: 20 },
    animate(dt: number) { animClouds(dt); V.core.emissiveIntensity = 2.6 + Math.sin(performance.now() * 0.0016) * 0.8; },
  };
}
