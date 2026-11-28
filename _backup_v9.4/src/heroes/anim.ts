// 程序化动画（不做动画文件）：由一份很小的「姿态状态」实时算出全身骨骼
// 这份状态正好也是联网要传的数据（位置、速度、朝向、俯仰、状态位、当前武器、动作）——联网时不需要同步骨骼
//   下半身：步态相位驱动双腿，步幅随速度；侧移时转动腿的摆动平面，后退时反向；起跳收腿、下落伸腿、落地下蹲；原地转身超过 60° 时脚步跟上
//   上半身：髋部跟移动方向，胸口最多扭 ±60° 对准瞄准方向，pitch 分摊到脊柱 / 胸 / 头
//   手臂：两段式解析 IK（右手到握把、左手到护木）；武器位置由瞄准方向 + 后坐弹簧 + 开镜决定
//   叠加动作：换弹（左手去弹匣再回来）、切枪、投掷、举盾、钩索、扶人（单膝跪）、倒地（跪坐，单手持手枪）
// tools/hero_preview.py 里有同一套公式的 Python 版，用来离线出姿势图（改这里记得同步）
import * as THREE from 'three';
import { V3, clamp, damp, wrapAngle, type Vec3 } from '../core/util';
import { BONES, BONE_IX, PARENT_IX, BIND, OFF } from './rig';
import type { TpWeapon } from './rig';

/** 姿态状态：本机玩家、AI 队友、远端玩家都把自己的状态写成这个，交给 HeroAvatar 去动 */
export interface PoseState {
  pos: Vec3; vel: Vec3;
  yaw: number;      // 瞄准朝向（模型约定：yaw = 0 时朝 +Z；玩家视角 yaw + π）
  pitch: number;    // 瞄准俯仰（向上为正）
  onGround: boolean; landV: number;   // landV：这一帧落地的竖直速度（只在落地那一帧非零）
  weapon: string;   // 第三人称武器模型 id（models.json）
  ads: number;      // 开镜 0~1
  reload: number;   // 换弹进度 0~1，-1 = 没在换弹
  swap: number;     // 切枪进度 0~1，-1 = 没在切
  shot: number;     // 开火计数：变了就踢一下后坐
  act: string;      // '' | throw | shield | grapple | charge | dash | revive | downed
  actT: number;     // 动作进度（throw 0~1）
  low: number;      // 放低武器 0~1（过场、冲刺）
}
export const makePose = (): PoseState => ({ pos: new V3(), vel: new V3(), yaw: 0, pitch: 0, onGround: true, landV: 0, weapon: 'rifle', ads: 0, reload: -1, swap: -1, shot: 0, act: '', actT: 0, low: 0 });
export function copyPose(o: PoseState, p: PoseState) {
  o.pos.copy(p.pos); o.vel.copy(p.vel); o.yaw = p.yaw; o.pitch = p.pitch; o.onGround = p.onGround; o.landV = p.landV; o.weapon = p.weapon;
  o.ads = p.ads; o.reload = p.reload; o.swap = p.swap; o.shot = p.shot; o.act = p.act; o.actT = p.actT; o.low = p.low; return o;
}

const AX = new V3(1, 0, 0), AY = new V3(0, 1, 0), AZ = new V3(0, 0, 1);
const IX = (n: string) => BONE_IX[n];
const HIPS = IX('hips'), SPINE = IX('spine'), CHEST = IX('chest'), HEAD = IX('head');
const UA = { L: IX('upperArmL'), R: IX('upperArmR') }, FA = { L: IX('foreArmL'), R: IX('foreArmR') }, HA = { L: IX('handL'), R: IX('handR') };
const TH = { L: IX('thighL'), R: IX('thighR') }, SH = { L: IX('shinL'), R: IX('shinR') }, FT = { L: IX('footL'), R: IX('footR') };
export const ARM_A = BIND[UA.L].distanceTo(BIND[FA.L]), ARM_B = BIND[FA.L].distanceTo(BIND[HA.L]);

const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qc = new THREE.Quaternion(), _qd = new THREE.Quaternion(), _qw = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _v = new V3(), _v2 = new V3(), _v3 = new V3(), _x = new V3(), _y = new V3(), _z = new V3(), _E = new V3(), _T = new V3(), _pole = new V3(), _EL = new V3(), _TL = new V3();
const rx = (q: THREE.Quaternion, a: number) => q.setFromAxisAngle(AX, a);
const ry = (q: THREE.Quaternion, a: number) => q.setFromAxisAngle(AY, a);
const rz = (q: THREE.Quaternion, a: number) => q.setFromAxisAngle(AZ, a);
/** 骨骼静止时沿 -Y：返回朝向 q，使 q·(0,-1,0) = dir，q·(0,0,1) 尽量接近 front */
function fromDir(q: THREE.Quaternion, dir: Vec3, front: Vec3) {
  _y.copy(dir).normalize().negate();
  _z.copy(front).addScaledVector(_y, -front.dot(_y));
  if (_z.lengthSq() < 1e-8) _z.set(0, 0, 1).addScaledVector(_y, -_y.z);
  _z.normalize(); _x.crossVectors(_y, _z);
  return q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}
/** 两段式解析 IK：肩 S → 目标 T，返回肘部位置；够不着时返回差多少（> 0） */
function twoBone(S: Vec3, T: Vec3, a: number, b: number, pole: Vec3, outE: Vec3) {
  _v.copy(T).sub(S); const L = _v.length(); const u = _v.divideScalar(Math.max(L, 1e-6));
  const Lc = clamp(L, Math.abs(a - b) + 1e-3, a + b - 1e-3);
  const ca = (a * a + Lc * Lc - b * b) / (2 * a * Lc), sa = Math.sqrt(Math.max(0, 1 - ca * ca));
  _v2.copy(pole).addScaledVector(u, -pole.dot(u)); if (_v2.lengthSq() < 1e-8) _v2.set(0, 0, 1); _v2.normalize();
  outE.copy(S).addScaledVector(u, a * ca).addScaledVector(_v2, a * sa);
  return L - (a + b);
}
interface Spring { x: number; v: number }
const step = (s: Spring, k: number, c: number, dt: number) => { s.v += (-k * s.x - c * s.v) * dt; s.x += s.v * dt; };

export class HeroAnim {
  hipsYaw = 0; phase = 0; gait = 0; phi = 0; air = 0; t = Math.random() * 10; turnT = 0; dirSign = 1;
  crouch: Spring = { x: 0, v: 0 }; kick: Spring = { x: 0, v: 0 }; lastShot = 0; low = 0; ads = 0; act = ''; actK = 0;
  /** 输出：各骨骼局部旋转 + 髋部位移（写到 THREE.Bone 上），武器在角色空间的位置与朝向 */
  Lq = BONES.map(() => new THREE.Quaternion()); Gq = BONES.map(() => new THREE.Quaternion()); Gp = BONES.map(() => new V3());
  hipOff = new V3(); wPos = new V3(); wQuat = new THREE.Quaternion();
  reach = [0, 0];   // 诊断：左右手够不着的距离（米）

  reset(yaw: number) { this.hipsYaw = yaw; this.gait = 0; this.air = 0; this.crouch.x = this.crouch.v = 0; this.kick.x = this.kick.v = 0; this.turnT = 0; }

  update(p: PoseState, dt: number, w: TpWeapon) {
    dt = Math.min(dt, 0.1);
    const s = Math.hypot(p.vel.x, p.vel.z);
    const fixed = p.act === 'downed' || p.act === 'revive';
    // ---- 髋部朝向与腿的摆动平面 ----
    let target = this.hipsYaw, phiT = 0; this.dirSign = 1;
    if (fixed) target = p.yaw;
    else if (s > 0.6 && p.onGround) {
      const mv = Math.atan2(p.vel.x, p.vel.z);
      let rel = wrapAngle(mv - p.yaw);
      if (Math.abs(rel) > 1.75) { rel = wrapAngle(rel - Math.PI); this.dirSign = -1; }   // 后退：腿反着走
      target = p.yaw + clamp(rel, -1.05, 1.05);
      phiT = clamp(wrapAngle(mv - target - (this.dirSign < 0 ? Math.PI : 0)), -0.8, 0.8);   // 剩下的角度靠转腿的摆动平面
    } else if (Math.abs(wrapAngle(p.yaw - this.hipsYaw)) > 1.05) this.turnT = 0.45;   // 原地转身超过 60°：脚步跟上
    if (this.turnT > 0 && !fixed) { this.turnT -= dt; target = p.yaw; }
    this.hipsYaw = wrapAngle(this.hipsYaw + wrapAngle(target - this.hipsYaw) * Math.min(1, dt * (this.turnT > 0 ? 10 : 7)));
    this.phi = damp(this.phi, phiT, 8, dt);
    // ---- 步态 ----
    const turning = this.turnT > 0 && s < 0.6;
    this.gait = damp(this.gait, fixed ? 0 : p.onGround ? (turning ? 0.3 : clamp(s / 5.5, 0, 1)) : 0, 8, dt);
    const cycle = 1.2 + 0.5 * s;   // 一个步态周期（两步）走过的距离：越快步子越大
    this.phase += turning ? dt * Math.PI * 3.2 : this.dirSign * dt * s / cycle * Math.PI * 2;
    this.air = damp(this.air, p.onGround || fixed ? 0 : 1, 10, dt);
    if (p.landV < -4) this.crouch.v += Math.min(-p.landV, 14) * 0.22;   // 落地下蹲
    step(this.crouch, 120, 14, dt); this.crouch.x = clamp(this.crouch.x, -0.1, 0.7);
    if (p.shot !== this.lastShot) { this.kick.v += 9; this.lastShot = p.shot; }
    step(this.kick, 300, 22, dt);
    this.low = damp(this.low, p.low, 6, dt); this.ads = damp(this.ads, p.ads, 10, dt);
    if (p.act !== this.act) { this.act = p.act; }
    this.actK = damp(this.actK, p.act ? 1 : 0, 14, dt);
    this.t += dt;
    this.evaluate(p, wrapAngle(p.yaw - this.hipsYaw), w);
  }

  private fk(i: number) {
    const pa = PARENT_IX[i];
    if (pa < 0) { this.Gq[i].copy(this.Lq[i]); this.Gp[i].copy(OFF[i]); return; }
    this.Gq[i].multiplyQuaternions(this.Gq[pa], this.Lq[i]);
    _v3.copy(OFF[i]); if (i === HIPS) _v3.add(this.hipOff);
    this.Gp[i].copy(_v3.applyQuaternion(this.Gq[pa])).add(this.Gp[pa]);
  }
  /** 把一根手臂摆到肘 E、腕 T，手掌朝向 handQ（角色空间） */
  private arm(S: 'L' | 'R', E: Vec3, T: Vec3, handQ: THREE.Quaternion) {
    const u = UA[S], f = FA[S], h = HA[S], Sp = this.Gp[u];
    const du = _v.copy(E).sub(Sp).normalize(), df = _v2.copy(T).sub(E).normalize();
    fromDir(this.Gq[u], du, df);
    this.Lq[u].copy(this.Gq[CHEST]).invert().multiply(this.Gq[u]);
    fromDir(this.Gq[f], df, _v3.copy(du).negate());
    this.Lq[f].copy(this.Gq[u]).invert().multiply(this.Gq[f]); this.Gp[f].copy(E);
    this.Gq[h].copy(handQ); this.Lq[h].copy(this.Gq[f]).invert().multiply(handQ); this.Gp[h].copy(E).addScaledVector(df, ARM_B);
  }

  private evaluate(p: PoseState, ay: number, w: TpWeapon) {
    const L = this.Lq; for (const q of L) q.identity();
    const ga = this.gait, ph = this.phase, air = this.air, cr = Math.max(0, this.crouch.x), act = p.act;
    const pitch = clamp(p.pitch, -1.2, 1.2);
    this.hipOff.set(0, ga * (-0.03 + 0.035 * Math.cos(2 * ph)), 0);
    // ---------- 腿 ----------
    if (act === 'revive') {   // 单膝跪：左脚在前，右膝着地
      rx(L[TH.L], -1.35); rx(L[SH.L], 1.45); rx(L[FT.L], -0.1);
      rx(L[TH.R], 0.05); rx(L[SH.R], 1.55); rx(L[FT.R], 0.55); this.hipOff.y -= 0.46;
    } else if (act === 'downed') {   // 跪坐
      L[TH.L].multiplyQuaternions(ry(_qa, 0.12), rx(_qb, -0.75)); rx(L[SH.L], 2.35); rx(L[FT.L], -0.1);
      L[TH.R].multiplyQuaternions(ry(_qa, -0.12), rx(_qb, -0.75)); rx(L[SH.R], 2.35); rx(L[FT.R], -0.1); this.hipOff.y -= 0.52;
    } else {
      for (const S of ['L', 'R'] as const) {
        const q = ph + (S === 'L' ? 0 : Math.PI), sw = 0.55 * ga * Math.sin(q), cq = Math.max(0, Math.cos(q));
        const kn = ga * (0.12 + (0.45 + 0.6 * ga) * cq);
        const th = sw + (S === 'L' ? 0.55 : 0.3) * air + cr * 0.55, kk = kn + (S === 'L' ? 0.9 : 1.25) * air + cr * 1.1;
        L[TH[S]].multiplyQuaternions(ry(_qa, this.phi), rx(_qb, -th)); rx(L[SH[S]], kk); rx(L[FT[S]], th - kk + 0.25 * ga * cq);
      }
      this.hipOff.y -= cr * 0.16;
    }
    // ---------- 躯干 ----------
    const oneHand = act === 'throw' || act === 'shield' || act === 'grapple' || act === 'revive' || act === 'charge' || act === 'downed';
    const hipHold = w.hold === 'hip';
    const stance = (hipHold ? -0.25 : w.hasStock ? -0.45 : -0.15) * (oneHand ? 0.3 : 1);   // 长枪：左肩前送（射击站姿）
    const T = clamp(ay, -1.05, 1.05) + stance;
    const lean = 0.1 * ga + (act === 'charge' ? 0.35 : act === 'dash' ? 0.25 : act === 'downed' ? 0.15 : 0);
    const breath = Math.sin(this.t * 1.7) * 0.015 * (1 - ga);
    L[SPINE].multiplyQuaternions(ry(_qa, 0.35 * T), rx(_qb, lean - 0.12 * pitch));
    L[CHEST].multiplyQuaternions(ry(_qa, 0.65 * T), rx(_qb, -0.22 * pitch + breath));
    for (let i = 0; i < BONES.length; i++) if (i !== HEAD && i !== UA.L && i !== UA.R && i !== FA.L && i !== FA.R && i !== HA.L && i !== HA.R) this.fk(i);
    // 头：朝向瞄准方向（俯仰限制在 ±0.6）
    _qc.multiplyQuaternions(ry(_qa, ay), rx(_qb, -clamp(0.75 * pitch, -0.6, 0.6)));
    L[HEAD].copy(this.Gq[CHEST]).invert().multiply(_qc); this.fk(HEAD);
    this.fk(UA.L); this.fk(UA.R);
    // ---------- 武器 ----------
    const aim = _qd.multiplyQuaternions(ry(_qa, ay), rx(_qb, -pitch));
    const rl = p.reload, rlk = rl < 0 ? 0 : Math.min(1, rl / 0.15) * Math.min(1, (1 - rl) / 0.15);
    const swk = p.swap < 0 ? 0 : Math.sin(Math.min(1, p.swap) * Math.PI);
    const kick = this.kick.x, low = this.low, ads = this.ads;
    const W = this.wQuat, O = this.wPos, C = this.Gp[CHEST], CQ = this.Gq[CHEST];
    if (act === 'downed') {
      W.copy(aim); O.copy(this.Gp[UA.R]).add(_v.set(0.04, -0.08, 0.44).applyQuaternion(aim)).sub(_v2.copy(w.grip).applyQuaternion(W));
    } else if (oneHand) {   // 单手低持：枪口朝前下方，挂在右侧
      W.multiplyQuaternions(ry(_qa, ay * 0.4), rx(_qb, 0.85));
      O.copy(C).add(_v.set(-0.2, -0.26, 0.2).applyQuaternion(CQ)).sub(_v2.copy(w.grip).applyQuaternion(W));
    } else if (hipHold) {   // 重武器腰间端着：枪身贴近右胯，俯仰只跟一半、枪口略低，左手握顶部提把
      W.multiplyQuaternions(ry(_qa, ay), rx(_qb, -0.55 * pitch + 0.06 - kick * 0.06 + 0.9 * swk + 0.4 * low)).multiply(rz(_qc, 0.3 * rlk));
      O.copy(C).add(_v.set(-0.12, -0.32 + 0.06 * ads, 0.2).applyQuaternion(CQ)).sub(_v2.copy(w.grip).applyQuaternion(W));
    } else {
      W.copy(aim).multiply(rx(_qa, -kick * 0.12 + 0.9 * swk + 0.5 * low)).multiply(rz(_qb, 0.45 * rlk));
      if (!w.stock) {   // 手枪：双手前伸
        _v3.copy(this.Gp[UA.L]).add(this.Gp[UA.R]).multiplyScalar(0.5);
        O.copy(_v3).add(_v.set(-0.04, -0.06, 0.40 - kick * 0.05).applyQuaternion(aim)).sub(_v2.copy(w.grip).applyQuaternion(W));
      } else {          // 长枪：枪托抵在右肩窝
        _v.set(-0.11 + 0.05 * ads, 0.14 + 0.03 * ads - 0.08 * low, 0.10).applyQuaternion(CQ);
        O.copy(C).add(_v).sub(_v2.copy(w.stock).applyQuaternion(W)).sub(_v.set(0, 0, kick * 0.06).applyQuaternion(W));
      }
    }
    // ---------- 手臂 IK ----------
    _T.copy(w.grip).applyQuaternion(W).add(O);
    this.reach[1] = twoBone(this.Gp[UA.R], _T, ARM_A, ARM_B, _pole.set(-0.75, -0.6, -0.25).applyQuaternion(CQ), _E);
    this.arm('R', _E, _T, W);
    const tL = _T;
    if (act === 'downed') tL.copy(C).add(_v.set(0.3, -0.66, 0.18).applyQuaternion(CQ));
    else if (act === 'throw') {
      const k = clamp(p.actT, 0, 1);
      if (k < 0.5) _v.set(0.32, 0.42, -0.2).lerp(_v2.set(0.12, 0.25, 0.55), k / 0.5);
      else _v.set(0.12, 0.25, 0.55).lerp(_v2.set(0.25, -0.2, 0.35), (k - 0.5) / 0.5);
      tL.copy(C).add(_v.applyQuaternion(CQ));
    } else if (act === 'shield' || act === 'charge') tL.copy(C).add(_v.set(0.14, 0.14, 0.52).applyQuaternion(CQ));
    else if (act === 'grapple') tL.copy(this.Gp[UA.L]).add(_v.set(0, 0, 0.6).applyQuaternion(aim));
    else if (act === 'revive') tL.copy(C).add(_v.set(0.12, -0.5, 0.42).applyQuaternion(CQ));
    else {
      tL.copy(w.fore).applyQuaternion(W).add(O);
      if (rl >= 0) {   // 换弹：左手去弹匣 → 腰间 → 弹匣 → 回护木
        const mg = _v.copy(w.mag).applyQuaternion(W).add(O);
        const belt = _v2.set(0.2, 0, 0.05).applyQuaternion(this.Gq[HIPS]).add(this.Gp[HIPS]);
        if (rl < 0.25) tL.lerp(mg, rl / 0.25);
        else if (rl < 0.5) tL.copy(mg).lerp(belt, (rl - 0.25) / 0.25);
        else if (rl < 0.75) tL.copy(belt).lerp(mg, (rl - 0.5) / 0.25);
        else tL.lerp(mg, 1 - (rl - 0.75) / 0.25);
      }
    }
    this.reach[0] = twoBone(this.Gp[UA.L], tL, ARM_A, ARM_B, _pole.set(0.55, -0.8, 0).applyQuaternion(CQ), _E);
    const EL = _EL.copy(_E), TL = _TL.copy(tL);   // 先存一份：下面的 fromDir / arm 会复用 _E/_T/_x/_z 这些临时向量
    let hq: THREE.Quaternion;
    if (!oneHand) hq = _qw.copy(W).multiply(rz(_qa, -Math.PI / 2));             // 托住护木：掌心朝上
    else if (act === 'shield' || act === 'charge' || act === 'grapple') hq = _qw.copy(aim).multiply(rx(_qa, -Math.PI / 2));   // 手掌朝前
    else hq = fromDir(_qw, _v.copy(TL).sub(EL), _v2.copy(EL).sub(this.Gp[UA.L]).negate());
    this.arm('L', _E.copy(EL), _T.copy(TL), _qc.copy(hq));
  }
}
