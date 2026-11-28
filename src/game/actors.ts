// 角色数组（M4）：本机玩家、远端玩家（联网前是镜像分身）、AI 队友都在 actors[] 里
// 敌人选目标、受伤、击退、倒地、扶起、电梯、流式加载、刷怪距离、医疗包都面向 actors[]；
// 相机、HUD、输入、持枪画面、声音声像只看本机玩家（player 仍然是本机角色，和原来一样）
import { V3, clamp, type Vec3 } from '../core/util';
import { player } from './state';
import { HEROES, type HeroId } from '../heroes/defs';

export type ActorKind = 'local' | 'remote' | 'ai';
export interface Actor {
  id: number; name: string; hero: HeroId; kind: ActorKind; color?: string;
  pos: Vec3; vel: Vec3;
  yaw: number;            // 视角朝向（玩家约定：yaw = 0 朝 -Z）
  onGround: boolean; r: number; h: number; eye: number;
  hp: number; maxHp: number; aggro: number; lastHurt: number;
  downed: boolean; downT: number;
  spectating: boolean;    // 真人：倒地超时 → 观战，到下一个存档点复活
  active: boolean;        // 在场
  use: boolean;           // 正按着互动键（真人）
  reviveP: number;        // 被真人扶起的进度 0~1（真人倒地时）
  rescueP: number;        // 被 AI 队友扶起的进度 0~1（真人倒地时）
  countScale?: boolean;   // 计入按人数缩放（默认计入；AI 不计）
  tempArmor?: number;     // 临时护甲（白鹭的纳米无人机）：受伤先扣它
  tempArmorT?: number;    // 临时护甲剩余秒数
  hurt(dmg: number, from: Vec3): void;
  knock(dir: Vec3, force: number, up: number): void;
  /** 头顶（名牌）位置 */
  head?(out: Vec3): Vec3;
}
/** 自带物理的真人角色（本机 / 远端）：电梯会带着走、医疗包能吃、引力脉冲能拉 */
export interface Body extends Actor { landV: number; speed: number; speedMul: number }

export const actors: Actor[] = [];
actors.push(player as unknown as Actor);
let _id = 1;
export const nextActorId = () => _id++;
export function addActor(a: Actor) { if (!actors.includes(a)) actors.push(a); }
export function removeActor(a: Actor) { const i = actors.indexOf(a); if (i > 0) actors.splice(i, 1); }

export const isHuman = (a: Actor) => a.kind !== 'ai';
/** 能被敌人当作目标 / 受到伤害 */
export const targetable = (a: Actor) => a.active && !a.downed && !a.spectating && a.hp > 0;

const _live: Actor[] = [], _hum: Actor[] = [], _party: Actor[] = [], _bodies: Body[] = [];
/** 所有能被打到的角色（真人 + AI） */
export function liveActors() { _live.length = 0; for (const a of actors) if (targetable(a)) _live.push(a); return _live; }
/** 在场的真人（包括倒地的，不包括观战的） */
export function humans() { _hum.length = 0; for (const a of actors) if (isHuman(a) && a.active && !a.spectating) _hum.push(a); return _hum; }
/** 这一局的所有真人（包括观战的） */
export function partyHumans() { _party.length = 0; for (const a of actors) if (isHuman(a) && a.active) _party.push(a); return _party; }
/** 自带物理的真人（不含观战的） */
export function bodies() { _bodies.length = 0; for (const a of actors) if (isHuman(a) && a.active && !a.spectating) _bodies.push(a as Body); return _bodies; }
/** 计入敌人缩放的人数（只数真人；镜像分身可以用 mirror({ scale: false }) 不计入） */
export function partySize() { let n = 0; for (const a of actors) if (isHuman(a) && a.active && a.countScale !== false) n++; return Math.max(1, n); }
/** 按人数缩放：生命 ×(1 + 0.6×(人数−1))，数量 ×(1 + 0.35×(人数−1)) */
export const hpScale = () => 1 + 0.6 * (partySize() - 1);
export const countScale = () => 1 + 0.35 * (partySize() - 1);
export function scaleCount<T>(list: T[]): T[] {
  const k = countScale(); if (k <= 1) return list;
  const extra = Math.round(list.length * (k - 1)), out = [...list];
  for (let i = 0; i < extra; i++) out.push(list[i % list.length]);
  return out;
}

export const chestOf = (a: Actor, out: Vec3) => out.set(a.pos.x, a.pos.y + 1.15, a.pos.z);
/**
 * 英雄体型差异化（heroes/avatar.ts 的 applyBuildScale）只缩放了可见的骨骼网格，碰撞体积本身
 * 一直是全员统一的常量（r=0.35, h=1.8），这是刻意的设计——这个函数之前只给敌方弹体/近战判定用，
 * 判定目标不是玩家操作的准星，没人会盯着这几厘米的误差。但 PVP 里枪口准星是玩家自己瞄的，
 * 铁砧（build.size 1.13）、渡鸦（1.07）这类比基准身形更高的英雄，视觉上的头/上半身会明显探出
 * 固定胶囊体的顶端（1.55m），瞄着看到的"上半身"打，判定其实落在胶囊体外——表现就是"上半身打不中、
 * 下半身才有效"。所以胶囊体的纵向范围和半径要按英雄的 build.size 跟着缩放，视觉和判定才对得上。
 */
const heroBuildScale = (a: Actor) => HEROES[a.hero]?.build?.size ?? 1;
/** 点 p 是否打中角色的胶囊体（脚上 0.35 ~ 1.55m 的轴线，按英雄体型缩放；半径 r + extra，也按体型缩放） */
export function hitsCapsule(a: Actor, p: Vec3, extra: number) {
  const k = heroBuildScale(a);
  const segY = clamp(p.y, a.pos.y + 0.35 * k, a.pos.y + 1.55 * k);
  return Math.hypot(p.x - a.pos.x, p.y - segY, p.z - a.pos.z) < a.r * k + extra;
}
/** 离 p 最近的可攻击角色；humanFirst：有真人时只在真人里找 */
export function nearestLive(p: Vec3, humanFirst = true): Actor | null {
  let best: Actor | null = null, bd = 1e9, bestH: Actor | null = null, bh = 1e9;
  for (const a of actors) {
    if (!targetable(a)) continue;
    const d = Math.hypot(a.pos.x - p.x, a.pos.z - p.z);
    if (d < bd) { bd = d; best = a; }
    if (isHuman(a) && d < bh) { bh = d; bestH = a; }
  }
  return humanFirst && bestH ? bestH : best;
}
/** 离 p 最近的可攻击真人的位置；没有就退回本机玩家的位置（敌人巡逻、逃跑、被打后转向用） */
export const nearestHumanPos = (p: Vec3) => (nearestLive(p, true) ?? player as unknown as Actor).pos;
/** 小队的「领队」：AI 队友跟着他走。本机玩家能动就是本机，否则是第一个能动的真人 */
export function leader(): Actor {
  const me = player as unknown as Actor;
  if (targetable(me)) return me;
  for (const a of actors) if (isHuman(a) && targetable(a)) return a;
  return me;
}
/** 离 p 水平 r 米内、正按着互动键的真人（扶人用）；except：不算他自己 */
export function reviverNear(p: Vec3, r: number, except?: Actor): Actor | null {
  for (const a of actors) {
    if (a === except || !isHuman(a) || !targetable(a) || !a.use) continue;
    if (Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < r && Math.abs(a.pos.y - p.y) < 2.5) return a;
  }
  return null;
}
/** 扶人速度：铁砧被动 ×1.5 */
export const reviveRate = (a: Actor) => a.hero === 'anvil' ? 1.5 : 1;
/** 离 p 水平 r 米内是否有能动的真人 */
export function humanWithin(p: { x: number; z: number }, r: number) {
  for (const a of actors) if (isHuman(a) && targetable(a) && Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < r) return true;
  return false;
}
/** 能动的真人里离 p 最近的水平距离 */
export function humanDist(p: { x: number; z: number }) {
  let d = 1e9; for (const a of actors) if (isHuman(a) && targetable(a)) d = Math.min(d, Math.hypot(a.pos.x - p.x, a.pos.z - p.z));
  return d;
}
/** 临时护甲先吸收伤害；返回扣完护甲后剩下的伤害（所有角色的 hurt 都先经过它） */
export function absorb(a: Actor, dmg: number) {
  const ar = a.tempArmor ?? 0; if (ar <= 0 || dmg <= 0) return dmg;
  const k = Math.min(ar, dmg); a.tempArmor = ar - k; return dmg - k;
}
export function giveArmor(a: Actor, amount: number, dur: number) { a.tempArmor = Math.max(a.tempArmor ?? 0, amount); a.tempArmorT = dur; }
/** 每步模拟：临时护甲倒计时，到时清零 */
export function updateActorBuffs(dt: number) {
  for (const a of actors) if ((a.tempArmorT ?? 0) > 0) { a.tempArmorT! -= dt; if (a.tempArmorT! <= 0) { a.tempArmorT = 0; a.tempArmor = 0; } }
}
/** 本机玩家的纽带光束现在连着谁（倒地的人被连着时会被扶起；mates.ts / campaign/runner.ts 读取） */
export const beamLink = { target: null as Actor | null, heal: false };
export const _tmpV = new V3();
