// 联网协议（M5b）：消息格式。第一版用 JSON（好调试），能玩以后再把快照换成二进制
// 服务器（server/net-server.ts）和客户端（net/client.ts）共用这个文件
import type { HeroId } from '../heroes/defs';
import type { Difficulty } from '../campaign/state';

export const NET_VERSION = 1;
export const DEFAULT_PORT = 8080;
export const SNAP_HZ = 20;          // 快照：每秒 20 次
export const SEND_HZ = 30;          // 客户端发输入：每秒最多 30 批
export const INTERP_MS = 100;       // 别人的角色 / 敌人：显示 100 毫秒前的状态（两个快照之间插值）
export const RESEND = 2;            // 每批输入额外带上最近 2 条已经发过的（丢包时服务器也能补上）
export const MAX_PLAYERS = 4;

/** 一条输入指令：[序号, dt, 左右, 前后, 跳, yaw, pitch, 互动, 开镜, 狙击镜] */
export type WireCmd = [number, number, number, number, 0 | 1, number, number, 0 | 1, 0 | 1, 0 | 1];
/** 第三人称显示用的状态：武器模型、开镜、换弹、切枪、开火计数、动作、动作进度、放低武器 */
export interface WireLook { w: string; ad: number; rl: number; sw: number; sh: number; act: string; at: number; lo: number }

export interface LobbyPlayer { slot: number; name: string; hero: HeroId; ready: boolean; conn: boolean; host: boolean }
export interface LobbyInfo { room: string; state: 'lobby' | 'game'; chapter: number; diff: Difficulty; players: LobbyPlayer[]; maxChapter: number }

// ---------- 客户端 → 服务器 ----------
export type C2S =
  | { t: 'hello'; v: number; name: string; create?: boolean; room?: string; token?: string; hero?: HeroId; unlocked?: number }
  | { t: 'lobby'; hero?: HeroId; chapter?: number; diff?: Difficulty; ready?: boolean }
  | { t: 'start' }
  | { t: 'in'; f: WireCmd[]; look: WireLook }
  | { t: 'ping'; c: number }
  | { t: 'leave' };

/**
 * 角色快照：[键, x, y, z, vx, vy, vz, 朝向, 俯仰, 状态位, 生命, 最大生命, 武器, 开镜, 换弹, 切枪, 开火计数, 动作, 动作进度, 放低]
 * 键：真人 'p0'~'p3'（座位号），AI 队友 'm:spark' 之类。朝向：真人是玩家约定（0 朝 -Z），队友是模型约定（0 朝 +Z）
 * 状态位：1 = 着地，2 = 倒地，4 = 观战
 */
export type WireActor = [string, number, number, number, number, number, number, number, number, number, number, number, string, number, number, number, number, string, number, number];
/** 敌人快照：[编号, 类型, x, y, z, 朝向, vx, vz, 生命, 最大生命, 瘫痪秒数, 隐形, AI 状态变化（没有变化是 0）] */
export type WireEnemy = [number, string, number, number, number, number, number, number, number, number, number, 0 | 1, Record<string, unknown> | 0];
/** 电梯 / 移动平台：[键, x, y, z, 停靠站（移动中 -1）] */
export type WireMover = [string, number, number, number, number];

// ---------- 服务器 → 客户端 ----------
export type S2C =
  | { t: 'welcome'; slot: number; token: string; lobby: LobbyInfo }
  | { t: 'lobby'; lobby: LobbyInfo }
  | { t: 'start'; chapter: number; diff: Difficulty; players: { slot: number; name: string; hero: HeroId }[]; mapEvents: string[] }
  | { t: 'snap'; st: number; ack: number; a: WireActor[]; e: WireEnemy[]; m: WireMover[]; mode: string }
  | { t: 'mapev'; name: string }
  | { t: 'pong'; c: number; st: number }
  | { t: 'feed'; html: string }
  | { t: 'err'; msg: string; fatal?: boolean };

/** 保留 n 位小数（缩短 JSON） */
export const rd = (v: number, k = 100) => Math.round(v * k) / k;
