// 敌人基类：由 models.json 生成可动骨架（每个部件按材质合并）+ 描边 + 命中判定球 + 解体残骸
import * as THREE from 'three';
import { V3, spring, type Vec3 } from '../core/util';
import { IS_TOUCH } from '../core/env';
import { scene } from '../core/render';
import { buildRigGeos, model, outlineMat, rigParent, type RigGeos } from '../models/parts';
import type { EnemyId } from '../world/mapdef';
import { hpScale } from '../game/actors';
import { enemyIds } from './registry';

export interface HitDef { g: string; c: number[]; r: number; head?: boolean; crit?: number }
export interface HitSphere extends HitDef { local: THREE.Vector3 }
export interface EnemyType {
  id: EnemyId; name: string; model: string; hp: number; flying?: boolean;
  boss?: boolean; aimY?: number; cullR?: number; moveR?: number;   // Boss：瞄准高度、射线粗筛半径、碰撞半径
  scale?: number; speedMul?: number; fireMul?: number; dmgMul?: number;   // 可选的体型/速度/开火节奏/伤害倍率(派生同款AI的变种敌人用,见 brute.ts / swarm.ts)
  colors: Record<string, number>; glow: number; visor: number; outline: number;
  hits: HitDef[];
  hierarchy: Record<string, string>;   // 部件 -> 父部件（'' 表示挂在根节点）
  build?(e: Enemy): void;              // 构造时调用一次（如创建护盾网格）
  spawn(e: Enemy): void;               // 每次出生时重置状态
  update(e: Enemy, dt: number): void;  // AI + 动画
  onHit?(e: Enemy, dmg: number, crit: boolean, dir: Vec3, p?: Vec3): void;   // p：命中点（Boss 用它判断打中了哪个部位）
  onKill?(e: Enemy): void;
  rayShield?(e: Enemy, o: Vec3, d: Vec3, maxT: number): number;
  damageShield?(e: Enemy, dmg: number, p: Vec3): void;
  // ---- 多阶段 Boss（可选）----
  phases?: number[];                   // 血条上的阶段分隔线（血量比例，例如 [0.7, 0.35]）
  title?(e: Enemy): string;            // 血条上的名字（可以带阶段名）
  warn?(e: Enemy): string;             // 当前招式的屏幕提示（空字符串 = 不显示）
  setPhase?(e: Enemy, n: number): void;   // 直接进入第 n 阶段（战役从存档点继续时用）
}

const SHADOW = new Set(['paint', 'dark', 'accent', 'solid']);   // 只有主体投影，小件与发光件不投影
const rigCache = new Map<string, RigGeos>();
const std = (o: any) => new THREE.MeshStandardMaterial(o);

export class Enemy {
  type: EnemyType;
  g = new THREE.Group();
  parts: Record<string, THREE.Group> = {};
  mats: Record<string, any> = {};
  outline: THREE.ShaderMaterial;
  hulls: THREE.Mesh[] = [];
  hits: HitSphere[];
  pivots: Record<string, THREE.Vector3>;
  pos = new V3(); vel = new V3(); yaw = 0; pitch = 0;
  hp = 0; maxHp = 1; alive = false; dying = 0; flash = 0; spawnT = 0; bob = 0;
  lastHitDir = new V3();
  markedUntil = 0;   // 渡鸦的标记（透视显示）
  hidden = false;    // 隐形中（相位刺客）：队友与炮台不会瞄准它
  stunT = 0;         // EMP 瘫痪剩余秒数（Boss 免疫）
  springs = { flX: spring(), flZ: spring(), kick: spring() };
  wreck: Record<string, { v: Vec3; w: Vec3 }> = {};
  ai: any = {};   // 各类型自己的 AI 状态
  nid = 0;        // 联网编号：服务器每次生成时分配；客户端收到快照后设成服务器的编号

  constructor(type: EnemyType) {
    this.type = type;
    const solid = IS_TOUCH ? type.colors : null;   // 触屏：非发光材质合并成一个顶点色材质
    const key = type.id + (solid ? ':solid' : '');
    if (!rigCache.has(key)) rigCache.set(key, buildRigGeos(model(type.model), 1, solid));
    const rig = rigCache.get(key)!;
    this.pivots = rig.pivots;
    const C = type.colors;
    this.mats.paint = new THREE.MeshPhysicalMaterial({ color: C.paint, roughness: 0.38, metalness: 0.05, clearcoat: 0.4, emissive: 0xffffff, emissiveIntensity: 0 });
    this.mats.accent = std({ color: C.accent, roughness: 0.45 });
    this.mats.dark = std({ color: C.dark, metalness: 0.55, roughness: 0.42 });
    this.mats.metal = std({ color: C.metal, metalness: 0.9, roughness: 0.3 });
    this.mats.glow = std({ color: 0x300a04, emissive: type.glow, emissiveIntensity: 3.5 });
    this.mats.visor = std({ color: 0x300a04, emissive: type.visor, emissiveIntensity: 4 });
    this.mats.core = std({ color: 0x301804, emissive: 0xffb02a, emissiveIntensity: 4 });
    if (solid) {
      const s = std({ vertexColors: true, metalness: 0.3, roughness: 0.42, emissive: 0xffffff, emissiveIntensity: 0 });
      this.mats.solid = this.mats.paint = this.mats.dark = this.mats.accent = this.mats.metal = s;
    }
    this.outline = outlineMat(type.outline);
    for (const gk in rig.geos) {
      const grp = new THREE.Group(); this.parts[gk] = grp;
      for (const mk in rig.geos[gk]) { const mesh = new THREE.Mesh(rig.geos[gk][mk], this.mats[mk]); mesh.castShadow = SHADOW.has(mk); grp.add(mesh); }
      const hull = new THREE.Mesh(rig.hull[gk], this.outline); hull.renderOrder = -1; grp.add(hull); this.hulls.push(hull);
    }
    // 层级：子部件位置 = 自身支点 - 父支点
    for (const gk in this.parts) {
      const pk = rigParent(model(type.model), gk, type.hierarchy);
      const parent = pk ? this.parts[pk] : this.g;
      parent.add(this.parts[gk]);
      const pv = rig.pivots[gk] || new V3(), ppv = pk ? (rig.pivots[pk] || new V3()) : new V3();
      this.parts[gk].position.copy(pv).sub(ppv);
      this.parts[gk].rotation.order = 'YXZ';
      this.parts[gk].userData.home = this.parts[gk].position.clone();
      this.parts[gk].userData.parent = parent;
      this.wreck[gk] = { v: new V3(), w: new V3() };
    }
    this.hits = type.hits.map(h => ({ ...h, local: new V3(h.c[0], h.c[1], h.c[2]).sub(rig.pivots[h.g] || new V3()) }));
    this.g.rotation.order = 'YXZ'; this.g.visible = false; scene.add(this.g);
    type.build?.(this);
  }
  /** 把被解体的部件放回原层级 */
  reassemble() {
    for (const gk in this.parts) {
      const p = this.parts[gk], parent = p.userData.parent as THREE.Object3D;
      if (p.parent !== parent) parent.add(p);
      p.position.copy(p.userData.home); p.rotation.set(0, 0, 0); p.scale.setScalar(1); p.visible = true;
    }
    for (const h of this.hulls) h.visible = true;
    this.springs.flX.x = this.springs.flX.v = this.springs.flZ.x = this.springs.flZ.v = this.springs.kick.x = this.springs.kick.v = 0;
  }
  spawn(p: Vec3) {
    this.reassemble();
    // 多人：生命 ×(1 + 0.6×(人数−1))；护盾塔按数量缩放（见 sovereign.ts），生命不变；Boss 的生命由战役运行器再乘难度
    this.pos.copy(p); this.vel.set(0, 0, 0); this.hp = this.maxHp = this.type.hp * (this.type.id === 'pylon' ? 1 : hpScale()); this.alive = true; this.dying = 0;
    this.g.visible = true; this.g.scale.setScalar(1); this.flash = 0; this.spawnT = 0.6; this.bob = Math.random() * 6;
    this.mats.paint.emissiveIntensity = 0; this.markedUntil = 0; this.hidden = false; this.stunT = 0;
    this.ai = {}; this.nid = enemyIds.next++;
    this.type.spawn(this);
    this.ai.lastSeen = performance.now();   // 最近一次交战时间（防卡死用）
  }
  /** 瞄准点（躯干中心）——测试机器人和炮台用 */
  aimPoint(out: Vec3) { return this.type.flying ? out.copy(this.pos) : out.set(this.pos.x, this.pos.y + (this.type.aimY ?? 1.25), this.pos.z); }
  /** 头部（或无人机镜头）中心 */
  headPoint(out: Vec3) {
    const h = this.hits.find(x => x.head) || this.hits[0];
    this.parts[h.g].updateWorldMatrix(true, false);
    return this.parts[h.g].localToWorld(out.copy(h.local));
  }
}
