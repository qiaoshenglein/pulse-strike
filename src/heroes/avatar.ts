// HeroAvatar：一个可见的英雄 = 骨架 + 刚性蒙皮网格 + 描边 + 第三人称武器 + 程序化动画
// 用法：每帧把姿态写进 avatar.pose，然后 avatar.update(dt)。本机玩家 / AI 队友 / 镜像分身 / 远端玩家都用它
import * as THREE from 'three';
import { V3, clamp, rand, type Vec3 } from '../core/util';
import { scene, camera } from '../core/render';
import { HEROES, type HeroId } from './defs';
import { BONES, PARENT_IX, OFF, BONE_IX, heroGeo, tpWeapon, skinOutlineMat, type HeroGeo, type TpWeapon } from './rig';
import { HeroAnim, makePose, type PoseState } from './anim';
import { MODELS } from '../models/parts';

const LOD_DIST = 40;
const SPHERE = new THREE.Sphere(new V3(0, 0.9, 0.1), 1.7);   // 手动给的包围球（含武器、各种姿势），避免按绑定姿势算的偏小
const shadowMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const shadowSkinMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const HIPS = BONE_IX.hips;
/**
 * 体型差异化:只对指定骨骼做局部缩放,不改变任何骨骼的位置(OFF)。
 * - 四肢骨骼(upperArm/foreArm/thigh/shin)只在 X/Z(粗细)方向缩放,Y(长度方向)恒为 1 —
 *   因为子骨骼相对父骨骼的偏移在这些骨骼上都是纯 Y 方向,缩放 X/Z 完全不影响任何子骨骼位置、
 *   也不影响 heroes/anim.ts 两段式 IK 的抓握点计算(该计算只用原始 OFF 常量)。
 * - chest 只缩放 Y/Z(胸腔纵深/高度),X 恒为 1,避免移动肩部(upperArmL/R)的横向挂点位置,
 *   从而保证武器握持点与渲染出来的手部网格不会错位。
 * - hips 只缩放 X/Z(骨盆宽/厚),Y 恒为 1——下肢是纯正向动力学摆动,没有外部目标点需要对齐,
 *   所以这里即使影响大腿挂点横向位置也不会有任何视觉错位风险。
 * - head 做完整缩放(头部是末端骨骼,没有子骨骼挂着任何需要对齐的东西)。
 * - 整体身高/块头差异交给 HeroAvatar.root 的统一缩放(对已经算好的骨架+武器整组缩放,
 *   脚部在绑定姿势下本就贴近 y=0,整体缩放后脚底偏移量仍然很小,不会穿地或悬空)。
 */
function applyBuildScale(bones: THREE.Bone[], build: NonNullable<import('./defs').HeroDef['build']>) {
  const set = (name: string, x: number, y: number, z: number) => { const b = bones[BONE_IX[name]]; if (b) b.scale.set(x, y, z); };
  const cy = build.chestY ?? 1, cz = build.chestZ ?? 1, hx = build.hipX ?? 1, hz = build.hipZ ?? 1;
  const ax = build.armX ?? 1, az = build.armZ ?? 1, lx = build.legX ?? 1, lz = build.legZ ?? 1, hd = build.head ?? 1;
  set('chest', 1, cy, cz); set('hips', hx, 1, hz); set('head', hd, hd, hd);
  for (const b of ['upperArmL', 'upperArmR', 'foreArmL', 'foreArmR']) set(b, ax, 1, az);
  for (const b of ['thighL', 'thighR', 'shinL', 'shinR']) set(b, lx, 1, lz);
}

export type AvatarMode = 'full' | 'shadow' | 'hidden';
export class HeroAvatar {
  hero: HeroId; root = new THREE.Group();
  bones: THREE.Bone[] = []; skel: THREE.Skeleton;
  geo: HeroGeo; armor: THREE.SkinnedMesh; glow: THREE.SkinnedMesh; hull: THREE.SkinnedMesh;
  armorMat: THREE.MeshStandardMaterial; glowMat: THREE.MeshBasicMaterial; outline: THREE.ShaderMaterial;
  weapon = new THREE.Group(); wSolid: THREE.Mesh; wGlow: THREE.Mesh; wMat: THREE.MeshStandardMaterial; tp!: TpWeapon; weaponId = ''; accent: string;
  anim = new HeroAnim(); pose: PoseState = makePose();
  flash = 0; mode: AvatarMode = 'hidden'; lo = false; down = 0;
  private _first = true;

  constructor(hero: HeroId, slotColor?: string) {
    this.hero = hero;
    const def = HEROES[hero], kit = MODELS[def.kit];
    this.accent = kit.colors.accent || def.color;
    this.geo = heroGeo(def.kit, slotColor || def.color);
    // 骨骼：位置 = 相对父骨骼的偏移（绑定姿势下没有旋转）
    for (let i = 0; i < BONES.length; i++) {
      const b = new THREE.Bone(); b.name = BONES[i]; b.position.copy(OFF[i]); this.bones.push(b);
      const pa = PARENT_IX[i]; (pa < 0 ? this.root : this.bones[pa]).add(b);
    }
    if (def.build) { applyBuildScale(this.bones, def.build); this.root.scale.setScalar(def.build.size ?? 1); }
    this.armorMat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.3, roughness: 0.48, emissive: 0xffffff, emissiveIntensity: 0 });
    this.glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(2.4, 2.4, 2.4) });
    this.outline = skinOutlineMat(0x3fd8ff);
    this.armor = new THREE.SkinnedMesh(this.geo.armor, this.armorMat);
    this.glow = new THREE.SkinnedMesh(this.geo.glow, this.glowMat);
    this.hull = new THREE.SkinnedMesh(this.geo.hull, this.outline); this.hull.renderOrder = -1;
    this.armor.castShadow = true; this.armor.receiveShadow = true;
    for (const m of [this.armor, this.glow, this.hull]) { m.boundingSphere = SPHERE.clone(); this.root.add(m); }
    this.root.updateMatrixWorld(true);
    this.skel = new THREE.Skeleton(this.bones);
    for (const m of [this.armor, this.glow, this.hull]) m.bind(this.skel);
    // 第三人称武器（挂在角色根节点下，位置每帧由动画给出）
    this.wMat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.45, roughness: 0.42 });
    this.wSolid = new THREE.Mesh(undefined, this.wMat);
    this.wGlow = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(2.2, 2.2, 2.2) }));
    this.wSolid.castShadow = true;
    this.weapon.add(this.wSolid, this.wGlow); this.root.add(this.weapon);
    this.setWeapon('rifle');
    this.root.visible = false; scene.add(this.root);
  }
  /** 换第三人称武器（models.json 的武器模型 id） */
  setWeapon(modelId: string) {
    if (modelId === this.weaponId) return;
    this.weaponId = modelId; this.tp = tpWeapon(modelId, this.accent);
    this.wSolid.geometry = this.tp.solid;
    if (this.tp.glow) { this.wGlow.geometry = this.tp.glow; this.wGlow.visible = this.mode === 'full'; } else this.wGlow.visible = false;
  }
  /** full：正常显示；shadow：只投影子（本机玩家第一人称时）；hidden：不显示 */
  setMode(m: AvatarMode) {
    if (m === this.mode) return;
    this.mode = m;
    this.root.visible = m !== 'hidden';
    const sh = m === 'shadow';
    this.armor.material = sh ? shadowSkinMat : this.armorMat;
    this.glow.visible = !sh; this.hull.visible = !sh; this.wGlow.visible = !sh && !!this.tp.glow;
    this.wSolid.material = sh ? shadowMat : this.wMat;
  }
  show(on: boolean) { if (!on) this.setMode('hidden'); else if (this.mode === 'hidden') this.setMode('full'); }
  /** 把状态直接跳到位（出生、读档、瞬移后调用，免得从旧位置慢慢转过来） */
  snap() { this.anim.reset(this.pose.yaw); this._first = false; }

  update(dt: number) {
    if (this.mode === 'hidden') return;
    const p = this.pose;
    if (this._first) this.snap();
    this.setWeapon(p.act === 'downed' ? 'pistol' : p.weapon);
    this.anim.update(p, dt, this.tp);
    const A = this.anim;
    for (let i = 0; i < this.bones.length; i++) this.bones[i].quaternion.copy(A.Lq[i]);
    this.bones[HIPS].position.copy(OFF[HIPS]).add(A.hipOff);
    this.root.position.copy(p.pos); this.root.rotation.set(0, A.hipsYaw, 0);
    this.weapon.position.copy(A.wPos); this.weapon.quaternion.copy(A.wQuat);
    if (this.mode !== 'full') return;
    // 受击闪白、倒地时面罩暗下来闪烁
    this.flash = Math.max(0, this.flash - dt * 6); this.armorMat.emissiveIntensity = this.flash * 0.7;
    this.down = p.act === 'downed' ? 1 : 0;
    this.glowMat.color.setScalar(this.down ? 0.6 + 0.5 * Math.sin(performance.now() * 0.006) : 2.4);
    // 描边宽度随距离（约 1.5 像素）+ 远距离低模
    const d = camera.position.distanceTo(p.pos);
    this.outline.uniforms.uW.value = clamp(d * 0.0032, 0.012, 0.075);
    const lo = d > LOD_DIST;
    if (lo !== this.lo) {
      this.lo = lo;
      this.armor.geometry = lo ? this.geo.armorLo : this.geo.armor; this.glow.geometry = lo ? this.geo.glowLo : this.geo.glow; this.hull.geometry = lo ? this.geo.hullLo : this.geo.hull;
    }
  }
  /** 枪口的世界坐标 */
  muzzleWorld(out: Vec3) { this.root.updateMatrixWorld(true); return this.weapon.localToWorld(out.copy(this.tp.muzzle)); }
  /** 头顶（名牌）位置 */
  headWorld(out: Vec3) { return out.set(this.pose.pos.x, this.pose.pos.y + (this.pose.act === 'downed' ? 1.25 : this.pose.act === 'revive' ? 1.5 : 2.05), this.pose.pos.z); }
  hit() { this.flash = 1; }
  /** 调试：随机抖一下（看描边、闪白） */
  poke() { this.flash = 1; this.anim.kick.v += 6 + rand() * 4; }
}
