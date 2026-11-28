// 地图：中央广场（地中海风格小镇广场，约 56m × 56m 可活动区域）
import * as THREE from 'three';
import { V3, rand, mat4 } from '../../core/util';
import { M, std } from '../materials';
import { addClouds } from './common';
import { pushGeo, boxGeo, box, cyl, building, crate, colliders, finalizeLevel, levelRoot, LV, platform, railing, addCollider, strut } from '../level';
import { addMover } from '../movers';
import { emit } from '../../fx/effects';
import type { MapDef } from '../mapdef';

export function buildPlaza(): MapDef {
  LV.aoBound = 40;
  // ---------- 地面 ----------
  {
    const g = boxGeo(140, 1, 140, 4); pushGeo(g, M.floor, mat4([0, -0.5, 0]));
  }
  // 北
  building(-17, -27, 14, 6, 9.5, M.plasterA, 's', { seed: 0 });
  building(-2, -27.5, 16, 7, 12.6, M.plasterB, 's', { seed: 1 });
  building(15, -27, 18, 6, 8.5, M.plasterC, 's', { seed: 2 });
  // 南
  building(-15, 27, 18, 6, 8.5, M.plasterB, 'n', { seed: 1 });
  building(2, 27.5, 16, 7, 11, M.plasterA, 'n', { seed: 2 });
  building(17, 27, 14, 6, 9.5, M.plasterC, 'n', { seed: 0 });
  // 西
  building(-27, -14, 6, 20, 10, M.plasterC, 'e', { seed: 2 });
  building(-27.5, 0, 7, 8, 6.5, M.stone, 'e', { seed: 1, awnings: false });
  building(-27, 14, 6, 20, 9, M.plasterA, 'e', { seed: 0 });
  // 东
  building(27, -15, 6, 18, 9, M.plasterA, 'w', { seed: 1 });
  building(27, 9, 6, 30, 11.5, M.plasterB, 'w', { seed: 2 });
  // 外圈隐形边界（防止穿出）
  [[0, -31, 70, 2], [0, 31, 70, 2], [-31, 0, 2, 70], [31, 0, 2, 70]].forEach(([x, z, w, d]) => colliders.push({ min: new V3(x - w / 2, 0, z - d / 2), max: new V3(x + w / 2, 30, z + d / 2) }));
  // 远景天际线与山
  [[-46, -58, 10, 38, 10], [-20, -66, 8, 30, 8], [30, -62, 12, 46, 12], [60, -30, 10, 34, 10], [-62, 30, 12, 28, 12], [44, 58, 10, 40, 10], [-30, 64, 8, 26, 8], [66, 22, 8, 24, 8]].forEach(([x, z, w, h, d], i) => {
    box(x, 0, z, w, h, d, [M.plasterA, M.plasterB, M.plasterC][i % 3], false);
    box(x, h, z, w + 0.6, 0.8, d + 0.6, M.stone, false);
    for (let y = 6; y < h - 2; y += 4) box(x, y, z, w + 0.05, 0.5, d + 0.05, M.glass, false);
  });
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * Math.PI * 2 + 0.3, r = 230 + rand() * 60;
    pushGeo(new THREE.ConeGeometry(60 + rand() * 50, 40 + rand() * 45, 7), M.far, mat4([Math.cos(a) * r, 18, Math.sin(a) * r], [0, rand() * 90, 0]));
  }

  // ---------- 广场中心：平台 + 能量核心 ----------
  box(0, 0, 0, 9, 0.45, 9, M.stone);
  [[0, 4.42, 8.6, 0.06], [0, -4.42, 8.6, 0.06], [4.42, 0, 0.06, 8.6], [-4.42, 0, 0.06, 8.6]].forEach(([x, z, w, d]) => box(x, 0.45, z, w, 0.03, d, M.glowCy, false));
  box(0, 0.45, 0, 2.6, 0.25, 2.6, M.darkMetal);
  cyl(0, 0.7, 0, 1.0, 1.15, 0.8, M.darkMetal, 24);
  cyl(0, 1.2, 0, 1.03, 1.03, 0.08, M.glowCy, 24);
  colliders.push({ min: new V3(-1.15, 0.45, -1.15), max: new V3(1.15, 1.5, 1.15) });
  // ---------- 掩体 ----------
  box(-7, 0, 9, 4.2, 1.15, 0.7, M.stone); box(-7, 1.15, 9, 4.4, 0.1, 0.85, M.stone, false);
  box(7, 0, -9, 4.2, 1.15, 0.7, M.stone); box(7, 1.15, -9, 4.4, 0.1, 0.85, M.stone, false);
  box(-13, 0, -7, 0.7, 1.15, 4.5, M.stone); box(-13, 1.15, -7, 0.85, 0.1, 4.7, M.stone, false);
  box(13, 0, 7, 0.7, 1.15, 4.5, M.stone); box(13, 1.15, 7, 0.85, 0.1, 4.7, M.stone, false);
  // 箱子（可跳上）
  crate(-16, 0, 15); crate(-14.6, 0, 15.2); crate(-15.8, 1.3, 15.1);
  crate(16, 0, -15); crate(16.1, 0, -13.6); crate(16, 1.3, -14.4);
  crate(-4.5, 0, -15.5); crate(20, 0, 10); crate(-20.5, 0, -12);
  box(9, 0, -18.5, 6, 2.6, 2.6, M.orange); box(9, 2.6, -18.5, 6.1, 0.1, 2.7, M.darkMetal, false);
  // 拱门
  for (const sx of [-18, 18]) {
    box(sx, 0, -3, 1.1, 5.2, 1.1, M.stone); box(sx, 0, 3, 1.1, 5.2, 1.1, M.stone);
    box(sx, 5.2, 0, 1.3, 1.0, 7.3, M.stone); box(sx, 6.2, 0, 1.5, 0.25, 7.6, M.stone, false);
    box(sx, 4.6, 0, 0.12, 0.12, 4.8, M.glowCy, false);
    pushGeo(new THREE.PlaneGeometry(1.6, 3.2), M.banner, mat4([sx + 0.62 * Math.sign(-sx), 3.2, 0], [0, 90, 0]));
  }
  // 细节：两座拱门之间头顶高处的彩旗绳（地中海小镇广场常见装饰，纯视觉，挂在 5.5m+ 高度，不挡路也不会和拱门结构相交）
  {
    const ropeY0 = 6.75, sagY = 6.15, n = 16;
    strut([-18, ropeY0, 0], [0, sagY, 0], 0.022, M.darkMetal, true);
    strut([0, sagY, 0], [18, ropeY0, 0], 0.022, M.darkMetal, true);
    const flagMats = [M.plasterA, M.plasterB, M.plasterC, M.orange];
    for (let i = 1; i < n; i++) {
      const t = i / n, x = -18 + 36 * t, sway = (t - 0.5) * (t - 0.5) * 4;   // 两端高、中间低的下垂曲线
      const y = ropeY0 - (ropeY0 - sagY) * (1 - sway);
      pushGeo(new THREE.ConeGeometry(0.2, 0.36, 3), flagMats[i % flagMats.length], mat4([x, y - 0.32, 0], [180, (i % 2) * 180, 0]));
    }
  }
  // 花坛 + 树
  for (const [x, z] of [[-9, -18], [9, 17], [20, -21], [-20.5, 20]]) {
    box(x, 0, z, 2.3, 0.7, 2.3, M.stone); box(x, 0.62, z, 2.0, 0.1, 2.0, M.trunk, false);
    cyl(x, 0.7, z, 0.12, 0.2, 2.6, M.trunk, 8);
    for (let k = 0; k < 4; k++) {
      const r = 1.1 + rand() * 0.6, a = rand() * 6.28;
      pushGeo(new THREE.IcosahedronGeometry(r, 1), k % 2 ? M.leaf : M.leaf2, mat4([x + Math.cos(a) * 0.6 * (k > 0 ? 1 : 0), 3.3 + k * 0.45 + rand() * 0.3, z + Math.sin(a) * 0.6 * (k > 0 ? 1 : 0)], [rand() * 40, rand() * 90, 0]));
    }
  }
  // 市集摊位
  {
    const x = 14, z = 16;
    box(x, 0, z, 3.2, 0.95, 1.3, M.wood);
    for (const [dx, dz] of [[-1.5, -0.6], [1.5, -0.6], [-1.5, 0.6], [1.5, 0.6]]) cyl(x + dx, 0, z + dz, 0.05, 0.05, 2.5, M.darkMetal, 8);
    pushGeo(new THREE.BoxGeometry(3.6, 0.05, 1.9), M.fabR, mat4([x, 2.55, z], [-10, 0, 0]));
    for (let k = 0; k < 4; k++) box(x - 1.1 + k * 0.72, 0.95, z, 0.55, 0.3, 0.45, [M.orange, M.shutter, M.fabY, M.crate][k], false);
  }
  // 路灯
  for (const [x, z] of [[-11, 11], [11, -11], [11, 12], [-11, -11.5]]) {
    cyl(x, 0, z, 0.08, 0.12, 4.2, M.darkMetal, 10); cyl(x, 0, z, 0.22, 0.26, 0.5, M.darkMetal, 10);
    box(x, 4.2, z, 0.5, 0.12, 0.5, M.darkMetal, false); box(x, 3.7, z, 0.34, 0.5, 0.34, M.lamp, false);
    colliders.push({ min: new V3(x - 0.25, 0, z - 0.25), max: new V3(x + 0.25, 4.3, z + 0.25) });
  }

  // 走道贴着北侧楼的南立面，东端接电梯井；电梯站上去自动出发，在另一端等它会自己开过来
  const LIFT = { x: 22.95, z: -22.5, w: 1.8, d: 2.3, top: 4.2 };
  {
    const WY = LIFT.top, X0 = 7, X1 = 22, Z0 = -23.7, Z1 = -21.3, cx = (X0 + X1) / 2, cz = (Z0 + Z1) / 2;
    platform(cx, WY, cz, X1 - X0, Z1 - Z0, M.crate, M.darkMetal, 0.25);
    for (const x of [11, 14.5, 18]) box(x, 0, Z1 - 0.2, 0.25, WY - 0.25, 0.25, M.darkMetal);          // 中间立柱
    box(cx, WY - 0.33, Z1 - 0.06, X1 - X0, 0.08, 0.06, M.glowOr, false);                                  // 走道前沿灯带
    railing(X0, Z1 - 0.05, X1, Z1 - 0.05, WY, M.darkMetal); addCollider(X0, WY, Z1 - 0.1, X1, WY + 1.0, Z1);   // 前栏杆（1m 高，可以跳过去）
    railing(X0 + 0.05, Z0, X0 + 0.05, Z1, WY, M.darkMetal); addCollider(X0, WY, Z0, X0 + 0.1, WY + 1.0, Z1);   // 西端栏杆
    // 电梯井：两根导轨 + 顶梁 + 指示灯 + 地面警示框
    const LX = LIFT.x, LZ = LIFT.z, LW = LIFT.w, LD = LIFT.d;
    for (const x of [LX - 0.65, LX + 0.65]) box(x, 0, Z0 - 0.13, 0.14, 5.4, 0.14, M.darkMetal);
    box(LX, 5.4, Z0 - 0.13, 1.6, 0.18, 0.16, M.darkMetal, false); box(LX, 5.25, Z0 - 0.04, 0.5, 0.12, 0.05, M.glowCy, false);
    for (const s of [-1, 1]) { box(LX + s * (LW / 2 + 0.06), 0, LZ, 0.1, 0.015, LD + 0.22, M.orange, false); box(LX, 0, LZ + s * (LD / 2 + 0.06), LW + 0.22, 0.015, 0.1, M.orange, false); }
  }
  // 立面横幅
  for (const bx of [-6, 2]) { pushGeo(new THREE.PlaneGeometry(1.4, 4), M.banner, mat4([bx, 7.6, -23.9])); box(bx, 9.6, -23.85, 1.6, 0.1, 0.1, M.darkMetal, false); }

  finalizeLevel(Infinity);   // 广场整张图常在视野内：单块合并最省绘制调用
  addMover({ name: '维修电梯', w: LIFT.w, d: LIFT.d, stops: [[LIFT.x, 0.3, LIFT.z], [LIFT.x, LIFT.top, LIFT.z]], mode: 'call', speed: 2.4 });   // 底站顶面 0.3m（可直接走上去）

  // ---------- 动态装饰：能量核心 / 云 ----------
  const coreGrp = new THREE.Group(); coreGrp.position.set(0, 2.5, 0); levelRoot.add(coreGrp);
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), std({ color: 0x0b3a44, emissive: 0x58f3ff, emissiveIntensity: 2.4, metalness: 0.2, roughness: 0.15, flatShading: true }));
  crystal.scale.set(1, 1.6, 1); crystal.castShadow = true; coreGrp.add(crystal);
  const ring1 = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.05, 8, 48), M.glowOr); coreGrp.add(ring1);
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.035, 8, 48), M.glowCy); coreGrp.add(ring2);
  const animClouds = addClouds(14);

  const _v = new V3(), _v2 = new V3();
  return {
    id: 'plaza', name: '中央广场',
    playerStart: new V3(0, 0, 20), playerYaw: 0,
    bounds: { x: 24, z: 24 }, airAlt: [3.2, 9],
    groundSpawns: [[-15, -20], [0, -21], [15, -21], [-21, -5], [21, 2], [-7, -5], [7, 5], [-20, 17], [3, 20], [18, 19]].map(([x, z]) => new V3(x, 0, z)),
    airSpawns: [[-18, -18], [18, -18], [0, -22], [-22, 8], [22, 8]].map(([x, z]) => new V3(x, 6, z)),
    waypoints: [[-18, -18], [-5, -19], [5, -20], [18, -18], [-21, 0], [21, -4], [-7, -4], [7, 4], [-18, 18], [0, 19], [18, 10], [-10, 13], [12, -4], [0, -8], [0, 9], [-15, 5], [15, -8]].map(([x, z]) => new V3(x, 0, z)),
    spawnDist: [16, 999], hunt: false,
    pickups: [[-21, 9], [21, -9]],
    // 单波：14 个敌人按顺序出场，同时在场上限 4
    waves: [{ roster: ['guard', 'guard', 'drone', 'guard', 'shield', 'crawler', 'crawler', 'mortar', 'guard', 'drone', 'medic', 'shield', 'rocket', 'crawler', 'crawler', 'guard', 'phantom', 'drone', 'guard'], maxActive: 4 }],
    breakTime: 0,
    atmosphere: {
      skyTop: 0x2c78d4, skyHor: 0xd3e8fb, skyBot: 0xe6d9c4, sunDir: [-0.5, 0.72, 0.42], sunColor: 0xfff0dc, sunInt: 3.1, sunGlow: [1.0, 0.86, 0.62],
      hemiSky: 0xcfe4ff, hemiGround: 0x8a7458, hemiInt: 0.55, envGround: 0x9a8668, envInt: 0.62,
      fog: 0xcfe3f7, fogNear: 70, fogFar: 340, exposure: 1.05, bloom: 0.42, aurora: 0, stars: 0, shadowSize: 36, shadowFollow: false,
    },
    menuCam: { center: new V3(0, 2.2, 0), radius: 15, height: 5.5 },
    animate(dt: number, now: number) {
      const t = now * 0.001;
      coreGrp.position.y = 2.5 + Math.sin(t * 1.3) * 0.15;
      crystal.rotation.y += dt * 0.8;
      ring1.rotation.set(Math.sin(t * 0.7) * 0.6 + 1.2, t * 0.9, 0);
      ring2.rotation.set(Math.cos(t * 0.5) * 0.5 + 1.7, -t * 0.6, 0.4);
      M.glowCy.emissiveIntensity = 2.8 + Math.sin(t * 2.2) * 0.6;
      if (rand() < dt * 8) emit(_v2.set((rand() - .5) * 1.2, 1.4, (rand() - .5) * 1.2), _v.set(0, 1 + rand(), 0), 1.4, 0.1, 0, [0.6, 3, 3.6], -0.2, 0.3);
      animClouds(dt);
    },
  };
}
