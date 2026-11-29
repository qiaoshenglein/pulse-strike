// PVP 对战:比分、重生、死亡挂钩(覆盖战役的 hooks.actorDown)。客户端和服务器共用这份逻辑。
// 设计说明见 docs/PVP_DESIGN.md 第 3 节。所有状态只在 pvpState.active 为 true 时才会被写入或读取,
// 单机 / 合作联机时 pvpState.active 恒为 false,这个模块整体是零风险的旁路逻辑,不会影响其他模式。
import { V3 } from '../core/util';
import { player, hooks } from '../game/state';
import { resetPlayer } from '../game/player';
import type { Actor } from '../game/actors';
import { RemoteActor } from '../heroes/control/remote';
import { ARENA_TEAM_SPAWNS } from '../world/maps/arena';

const RESPAWN_DELAY = 3500;   // 死后多少毫秒重生
const MATCH_MS = 8 * 60 * 1000;   // 一局最长时长(也可以改成"杀满 N 个先到先赢")
const KILL_CAP = 20;

export const pvpState = {
  active: false,
  scores: new Map<number, { kills: number; deaths: number }>(),
  lastHitBy: new Map<Actor, number>(),      // 受击者 -> 最后打他的那个人的 slot(处理击杀归属)
  respawnAt: new Map<Actor, number>(),      // 受击者 -> 可以重生的时间戳(performance.now())
  endsAt: 0,
};

/** 本机角色 <-> 座位号(server.ts / client.ts 设置,PVP 模块本身不关心怎么对应上的) */
export const pvpActors = new Map<number, Actor>();

export const pvpHooks = {
  /** 有人被击杀 */
  onKill: null as null | ((killerSlot: number, victimSlot: number) => void),
  /** 比赛结束:按 kills 排好的比分表 */
  onMatchEnd: null as null | ((scores: { slot: number; kills: number; deaths: number }[]) => void),
};

let savedActorDown: typeof hooks.actorDown | null = null;
/** 开一局 PVP:slots 是参战的座位号列表 */
export function pvpStart(slots: number[]) {
  pvpState.scores.clear(); pvpState.lastHitBy.clear(); pvpState.respawnAt.clear();
  for (const s of slots) pvpState.scores.set(s, { kills: 0, deaths: 0 });
  pvpState.endsAt = performance.now() + MATCH_MS;
  if (!savedActorDown) savedActorDown = hooks.actorDown;
  hooks.actorDown = pvpActorDown;
  pvpState.active = true;
}
/** 收局:还原战役的 hooks.actorDown(不影响下一局普通战役 / 合作联机) */
export function pvpEnd() {
  pvpState.active = false; pvpActors.clear();
  if (savedActorDown) { hooks.actorDown = savedActorDown; savedActorDown = null; }
}
/** 一次命中落地时记一下"是谁打的",死亡时用来算击杀归属(只有服务器会调用) */
export function pvpRecordHit(victim: Actor, bySlot: number) {
  if (!pvpState.active) return;
  pvpState.lastHitBy.set(victim, bySlot);
}
function bump(slot: number, key: 'kills' | 'deaths') {
  const s = pvpState.scores.get(slot); if (s) s[key]++;
}
/** 角色 -> 座位号(server.ts 调用前把 pvpActors 填好) */
function slotOf(a: Actor): number | undefined {
  for (const [slot, act] of pvpActors) if (act === a) return slot;
  return undefined;
}
/** 覆盖 hooks.actorDown:记分 + 安排重生,不进入战役的倒地 / 观战流程。
 *  返回值和战役的约定一致:true = 已经完全处理好了(调用方不要再做默认行为) */
function pvpActorDown(a: Actor): boolean {
  if (!pvpState.active) return savedActorDown ? savedActorDown(a) : false;
  const victimSlot = slotOf(a);
  const killerSlot = pvpState.lastHitBy.get(a);
  if (victimSlot !== undefined) bump(victimSlot, 'deaths');
  if (killerSlot !== undefined && victimSlot !== undefined && killerSlot !== victimSlot) bump(killerSlot, 'kills');
  if (victimSlot !== undefined) pvpHooks.onKill?.(killerSlot ?? -1, victimSlot);
  pvpState.respawnAt.set(a, performance.now() + RESPAWN_DELAY);
  pvpState.lastHitBy.delete(a);
  if (a === (player as unknown as Actor)) { player.spectating = true; player.hp = 0; return true; }
  return false;   // RemoteActor:让 hurt() 里既有的 this.spectate() 自动执行(隐藏角色、标记观战)
}
/**
 * 每 tick 调用一次,处理重生(服务器和客户端都要调用,保证双方的视觉一致);
 * isServer=true 时额外判定比赛是否结束(只有服务器判胜负,客户端只负责摆好角色位置)。
 * 返回 true 表示这一局刚刚判定结束(调用方据此广播 pvpEnd 事件、切回大厅)
 */
export function updatePvp(isServer: boolean): boolean {
  if (!pvpState.active) return false;
  const now = performance.now();
  for (const [a, at] of [...pvpState.respawnAt]) {
    if (now < at) continue;
    pvpState.respawnAt.delete(a);
    const slot = slotOf(a); if (slot === undefined) continue;
    const s = ARENA_TEAM_SPAWNS[((slot % ARENA_TEAM_SPAWNS.length) + ARENA_TEAM_SPAWNS.length) % ARENA_TEAM_SPAWNS.length];
    const pos = new V3(s.pos[0], s.pos[1], s.pos[2]);
    if (a === (player as unknown as Actor)) resetPlayer(pos, s.yaw);
    else { const r = a as RemoteActor; r.standUp(1); r.place(pos, s.yaw); }
  }
  if (!isServer) return false;
  const over = now > pvpState.endsAt || [...pvpState.scores.values()].some(s => s.kills >= KILL_CAP);
  if (over) {
    const scores = [...pvpState.scores.entries()].map(([slot, s]) => ({ slot, ...s })).sort((x, y) => y.kills - x.kills || x.deaths - y.deaths);
    pvpHooks.onMatchEnd?.(scores);
    return true;
  }
  return false;
}
