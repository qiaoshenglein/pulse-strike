// 全局游戏状态 + 跨模块回调（hooks 用来打断模块间的循环依赖：由 main.ts 统一接线）
import { V3, type Vec3 } from '../core/util';

export const player = {
  pos: new V3(), vel: new V3(), yaw: 0, pitch: 0, onGround: true, landV: 0,
  r: 0.35, h: 1.8, eye: 1.62, hp: 200, maxHp: 200, stepT: 0, lastHurt: -1e9,
  downed: false, downT: 0,   // 战役：倒地等待队友救援
};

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
export const addUlt = (v: number) => { ult.charge = Math.min(ult.cost, ult.charge + v); };
/** 轨道炮台强化倍率（第 5 章轨道上行完成后：伤害 ×dmg、持续时间 ×dur）；Boss 出生 / 被击败时还原为 1 */
export const ultBoost = { dmg: 1, dur: 1 };

/** 友方单位（轨道炮台、队友）：敌人会把它们当作攻击目标 */
export interface Ally { pos: Vec3; alive: boolean; radius: number; kind: 'turret' | 'ally'; name?: string; ground?: Vec3; hurt(dmg: number, from?: Vec3): void }
export const allies: { turret: Ally | null; team: Ally[] } = { turret: null, team: [] };
const _al: Ally[] = [];
/** 当前存活的友方单位（不含玩家） */
export function allyList() { _al.length = 0; if (allies.turret && allies.turret.alive) _al.push(allies.turret); for (const a of allies.team) if (a.alive) _al.push(a); return _al; }
/** 能量屏障（铁砧）：竖直矩形，挡住敌方能量弹和激光 */
export interface Barrier { c: Vec3; n: Vec3; r: Vec3; hw: number; hh: number; on: boolean }
export const barriers: Barrier[] = [];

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
  /** 玩家生命归零时调用；返回 true 表示进入倒地（战役），否则判负 */
  playerDown: (): boolean => false,
  /** 战役喊话（键名对应 campaign/callouts.ts） */
  callout: (_key: string) => {},
  /** 首次遭遇某种敌人时的情报提示 */
  intel: (_id: string) => {},
  /** 让铁砧在 at 处朝 facing 展开能量屏障（Boss 全屏技能前用）；没有可用的铁砧时返回 false。由队友模块设置 */
  barrierAt: (_at: Vec3, _facing: Vec3): boolean => false,
};
