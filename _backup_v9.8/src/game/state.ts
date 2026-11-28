// 全局游戏状态 + 跨模块回调（hooks 用来打断模块间的循环依赖：由 main.ts 统一接线）
import { V3, type Vec3 } from '../core/util';
import type { HeroId } from '../heroes/defs';
import type { Actor } from './actors';

/** 技能接管移动的种类（冲刺 / 盾冲 / 钩索 / 推进背包） */
export type CtlKind = '' | 'dash' | 'charge' | 'grapple' | 'jet';
export interface Ctl { kind: CtlKind; t: number; v: Vec3; noGrav: boolean }
/** 本机玩家（也是 actors[0]，见 game/actors.ts） */
export const player = {
  pos: new V3(), vel: new V3(), yaw: 0, pitch: 0, onGround: true, landV: 0,
  r: 0.35, h: 1.8, eye: 1.62, hp: 200, maxHp: 200, stepT: 0, lastHurt: -1e9,
  downed: false, downT: 0,   // 战役：倒地等待队友救援
  // ---- 英雄（heroes/abilities.ts 的 applyHero 设置）----
  hero: 'spark' as HeroId, speed: 5.5, dmgTaken: 1, aggro: 1,
  speedMul: 1,               // 技能临时减速（举盾等），每帧由技能模块设置
  /** 技能接管移动（冲刺 / 盾冲 / 钩索）：kind 为空时正常移动；noGrav 时竖直速度也由 v 决定 */
  ctl: { kind: '' as CtlKind, t: 0, v: new V3(), noGrav: false },
  // ---- 角色数组（M4）----
  id: 0, name: '你', kind: 'local' as 'local' | 'remote' | 'ai', active: true, color: '#58f3ff',
  spectating: false,         // 多人战役：倒地超时后观战，到下一个存档点复活
  use: false,                // 这一步正按着互动键（E / 「互动」）
  reviveP: 0, rescueP: 0, countScale: true,
  tempArmor: 0, tempArmorT: 0,   // 临时护甲（白鹭的纳米无人机）
  hurt: (_dmg: number, _from: Vec3) => {}, knock: (_dir: Vec3, _force: number, _up: number) => {},   // 由 game/player.ts 设置
};
/** 碰撞体积全员相同（半径 0.35、高 1.8、眼高 1.62），所有地图、楼梯、门洞、电梯不用改 */

export type Mode = 'menu' | 'play' | 'pause' | 'over';
export const game = {
  mode: 'menu' as Mode, kills: 0, total: 0, shots: 0, hits: 0, crits: 0,
  t0: 0, dmgTaken: 0, dmgDealt: 0, ultsUsed: 0, turretKills: 0, allyKills: 0,
  dmgMul: 1,   // 敌人对玩家与队友的伤害倍率（难度）
  cine: false, // 正在播放过场镜头（campaign/cutscene.ts 设置；Boss 在过场里不出招）
};

export const input = {
  keys: {} as Record<string, boolean>,
  lookDX: 0, lookDY: 0,      // 本帧视角增量（持枪摆动用）
  moveX: 0, moveY: 0,        // 触屏摇杆
  jumpReq: false,
  use: false,                // 触屏「互动」按钮按住（等同键盘 E）
};

/** 相机震动 / 后坐 */
export const camFx = { shake: 0, kick: 0, kickV: 0, down: 0 };

/** 终极技能充能：造成伤害 1:1、击杀 +60、每秒 +3（约 60~80 秒一次） */
export const ult = { charge: 0, cost: 1600, gainPerKill: 60, passive: 3 };
/** 终极充能记到谁头上：默认本机玩家（ult）；联网服务器结算某个玩家的伤害 / 治疗时临时换成他的（heroes/abilities.ts 的 withCtx） */
export const ultSink = { u: ult as { charge: number; cost: number } };
export const addUlt = (v: number) => { const u = ultSink.u; u.charge = Math.min(u.cost, u.charge + v); };
/** 轨道炮台强化倍率（第 5 章轨道上行完成后：伤害 ×dmg、持续时间 ×dur）；Boss 出生 / 被击败时还原为 1 */
export const ultBoost = { dmg: 1, dur: 1 };

/** 友方单位（现在只有轨道炮台；队友和玩家在 game/actors.ts 的 actors[] 里）：敌人会把它们当作攻击目标 */
export interface Ally { pos: Vec3; alive: boolean; radius: number; kind: 'turret' | 'ally'; name?: string; ground?: Vec3; aggro?: number; hurt(dmg: number, from?: Vec3): void }
export const allies: { turret: Ally | null; team: Ally[] } = { turret: null, team: [] };
const _al: Ally[] = [];
/** 当前存活的友方单位（不含玩家和队友，即轨道炮台） */
export function allyList() { _al.length = 0; if (allies.turret && allies.turret.alive) _al.push(allies.turret); for (const a of allies.team) if (a.alive) _al.push(a); return _al; }
/** 能量屏障（铁砧）：竖直矩形，挡住敌方能量弹和激光 */
export interface Barrier { c: Vec3; n: Vec3; r: Vec3; hw: number; hh: number; on: boolean }
export const barriers: Barrier[] = [];
/** 穹顶（铁砧终极）：球形护罩，穿过球面的敌方投射物、激光、爆炸、Boss 全屏充能都会被挡住（里外两个方向都挡） */
export interface Dome { c: Vec3; r: number; on: boolean }
export const domes: Dome[] = [];
/** 全队增益：解析（渡鸦终极）期间所有友方打弱点 ×weakMul */
export const buffs = { weakUntil: 0, weakMul: 1.5 };
/** 最近一次被屏障 / 穹顶挡住的是哪一个（enemies/common.ts 的 hitBarrier 写入，heroes/gear.ts 读取播放涟漪） */
export const shieldHit = { dome: -1 };

export type DamageSource = 'player' | 'turret' | 'ally' | 'self';
export const hooks = {
  pause: () => {},
  endGame: (_win: boolean) => {},
  onEnemyKilled: (_name: string, _crit: boolean, _source: DamageSource) => {},
  hitMarker: (_crit: boolean, _kill: boolean) => {},
  refreshHud: () => {},
  feed: (_html: string) => {},
  wave: (_title: string, _sub: string) => {},
  waveCleared: (_n: number) => {},
  /** 真人角色生命归零时调用；返回 true 表示进入倒地 / 观战（战役），false：本机玩家判负、远端角色退出本局 */
  actorDown: (_a: Actor): boolean => false,
  /** 把一个倒地的角色立刻扶起（白鹭的复苏）；由战役运行器设置，处理真人 / AI 的差别 */
  reviveActor: (_a: Actor, _frac: number) => {},
  /** 战役喊话（键名对应 campaign/callouts.ts） */
  callout: (_key: string) => {},
  /** 首次遭遇某种敌人时的情报提示 */
  intel: (_id: string) => {},
  /** 让铁砧在 at 处朝 facing 展开能量屏障（Boss 全屏技能前用）；没有可用的铁砧时返回 false。由队友模块设置 */
  barrierAt: (_at: Vec3, _facing: Vec3): boolean => false,
};
