// 联网协议（M5b）：消息格式。第一版用 JSON（好调试），能玩以后再把快照换成二进制
// 服务器（server/net-server.ts）和客户端（net/client.ts）共用这个文件
import type { HeroId } from '../heroes/defs';
import type { Difficulty } from '../campaign/state';
import type { CastEv } from './state';
import type { CampWire } from '../campaign/runner';
import type { Shot } from '../campaign/cutscene';

export const NET_VERSION = 4;   // v9.10：文字聊天
export const DEFAULT_PORT = 8080;
export const SNAP_HZ = 20;          // 快照：每秒 20 次
export const SEND_HZ = 30;          // 客户端发输入：每秒最多 30 批
export const INTERP_MS = 100;       // 别人的角色 / 敌人：显示 100 毫秒前的状态（两个快照之间插值）
export const RESEND = 2;            // 每批输入额外带上最近 2 条已经发过的（丢包时服务器也能补上）
export const MAX_CAMPAIGN_PLAYERS = 4;    // 合作战役：默认 4 个位置
export const MAX_PVP_PLAYERS = 12;        // PVP：默认 12 人，两队各 6 个位置
export const PVP_TEAM_SIZE = 6;           // PVP 队伍人数（座位号 < 这个数 = A 队，否则 B 队）
export const MAX_PLAYERS = MAX_CAMPAIGN_PLAYERS;   // 兼容旧引用
/** PVP 的队伍：座位号 < PVP_TEAM_SIZE 是 A 队，否则 B 队（两队各 6 个座位，见 MAX_PVP_PLAYERS） */
export const pvpTeamOf = (slot: number): 0 | 1 => slot < PVP_TEAM_SIZE ? 0 : 1;

/**
 * 一条输入指令：[0 序号, 1 dt, 2 左右, 3 前后, 4 跳, 5 yaw, 6 pitch, 7 互动, 8 开镜, 9 狙击镜, 10 速度倍率,
 *   （技能接管移动 / 改过速度 / 外力推动时才有）11 种类, 12~14 技能速度, 15 标记位（1 无重力 2 改过速度 4 外力）, 16~18 改成的速度, 19~20 外力推动]
 */
export type WireCmd = number[];
/** 一次命中：[武器下标, 敌人编号, 标记位（1 爆头 2 打在能量盾上 4 击落火箭弹）, 部位倍率, 距离, 蓄力, 起点 x y z, 命中点 x y z] */
export type WireHit = number[];
/** 服务器 → 客户端的即时事件（可靠发送，不参与模拟丢包） */
export type NetEv =
  | { k: 'nade'; from: number[]; v: number[]; fuse: number; by: string }           // 有人扔了 EMP 手雷（by 是自己的话本地已经扔过了）
  | { k: 'res'; at: number[]; r: number }                                          // 复苏的光环
  | { k: 'kill'; nid: number; by: string; crit: boolean; name: string }           // 敌人被击毁：by 是真人的键 / 'ally' / 'turret'
  | { k: 'hurt'; key: string; dmg: number; fx: number; fz: number }               // 真人受伤（给他本人播画面效果）
  | { k: 'retry' } | { k: 'fail' }                                                  // 全灭读档 / 任务失败
  | { k: 'line'; who: string; text: string; u: boolean }                            // 台词（服务器开始显示这一句）
  | { k: 'cine'; shots: Shot[] } | { k: 'cineEnd' }                                 // 过场开始 / 结束
  | { k: 'banner'; t: string; s: string }                                           // 横幅（存档、从存档点继续…）
  | { k: 'win'; ch: number; last: boolean; next: number; secs: number; kills: number; deaths: number; wait: number }   // 章节完成（next：下一章下标，-1 = 没有）                                                 // 全灭读档 / 任务失败
  | { k: 'pvpKill'; killer: string; killerName: string; victim: string; victimName: string }   // PVP：一次击杀（killer 为空串表示环境/无归属）
  | { k: 'pvpEnd'; text: string };                                                   // PVP：比赛结束，text 是排好名次的比分播报（html）
/** 第三人称显示用的状态：武器模型、开镜、换弹、切枪、开火计数、动作、动作进度、放低武器 */
export interface WireLook { w: string; ad: number; rl: number; sw: number; sh: number; act: string; at: number; lo: number }

export interface LobbyPlayer { slot: number; name: string; hero: HeroId; ready: boolean; conn: boolean; host: boolean; guest?: boolean; bot?: boolean }
export interface LobbyInfo { room: string; state: 'lobby' | 'game'; chapter: number; diff: Difficulty; players: LobbyPlayer[]; maxChapter: number; pvp: boolean }

// ---------- 客户端 → 服务器 ----------
export type C2S =
  | { t: 'hello'; v: number; name: string; create?: boolean; room?: string; token?: string; hero?: HeroId; unlocked?: number }
  | { t: 'lobby'; hero?: HeroId; chapter?: number; diff?: Difficulty; ready?: boolean; pvp?: boolean; slot?: number }   // slot：房主改一个机器人的英雄时才带（不带=改自己）
  | { t: 'lobbySlot'; from: number; to: number }   // 大厅管理：把 from 座位的人挪到空位 to（自己挪自己 / 房主挪机器人，见服务器校验）
  | { t: 'lobbyAddBot'; slot: number }             // 大厅管理：房主在空位 slot 加一个机器人（占位，没有实际战斗 AI）
  | { t: 'lobbyKick'; slot: number }                // 大厅管理：房主清空 slot（踢人或移除机器人）
  | { t: 'start' }
  | { t: 'in'; gid: number; f: WireCmd[]; look: WireLook; h?: WireHit[]; c?: CastEv[]; bm?: [string, number] }
  | { t: 'skip' }
  | { t: 'chat'; text: string }   // 发一条聊天（v9.10）
  | { t: 'ready'; gid: number }   // 这一章的地图建好了   // h 命中，c 技能施放，bm 光束现在连着谁（真人的键 / 敌人编号）
  | { t: 'ping'; c: number; r?: number }   // r：客户端测到的往返延迟（后台显示用）
  | { t: 'leave' };

/**
 * 角色快照：[键, x, y, z, vx, vy, vz, 朝向, 俯仰, 状态位, 生命, 最大生命, 武器, 开镜, 换弹, 切枪, 开火计数, 动作, 动作进度, 放低]
 * 键：真人 'p0'~'p3'（座位号），AI 队友 'm:spark' 之类。朝向：真人是玩家约定（0 朝 -Z），队友是模型约定（0 朝 +Z）
 * 状态位：1 = 着地，2 = 倒地，4 = 观战
 */
export type WireActor = [string, number, number, number, number, number, number, number, number, number, number, number, string, number, number, number, number, string, number, number, number, number, number];   // 最后三个：临时护甲、被扶起的进度 0~1、倒地计时（真人：倒了几秒；AI：还剩几秒自己起来）
/** 敌人快照：[编号, 类型, x, y, z, 朝向, vx, vz, 生命, 最大生命, 瘫痪秒数, 隐形, AI 状态变化（没有变化是 0）, 被标记的剩余秒数] */
export type WireEnemy = [number, string, number, number, number, number, number, number, number, number, number, 0 | 1, Record<string, unknown> | 0, number];
/** 电梯 / 移动平台：[键, x, y, z, 停靠站（移动中 -1）] */
export type WireMover = [string, number, number, number, number];

// ---------- 服务器 → 客户端 ----------
export type S2C =
  | { t: 'welcome'; slot: number; token: string; lobby: LobbyInfo }
  | { t: 'lobby'; lobby: LobbyInfo }
  | { t: 'start'; gid: number; chapter: number; diff: Difficulty; players: { slot: number; name: string; hero: HeroId }[]; mapEvents: string[] }
  | { t: 'snap'; st: number; ack: number; a: WireActor[]; e: WireEnemy[]; m: WireMover[]; mode: string;
      me?: { u: number; en: number; br: number; ut: number };   // 只给收件人自己的：终极充能、屏障能量、屏障恢复倒计时、持续型终极剩余
      g?: Gear; cp?: CampWire | null; pvp?: [number, number, number][] }   // PVP：[座位号, 击杀, 死亡][]，只在 PVP 房间里有
  | { t: 'ev'; l: NetEv[] }
  | { t: 'mapev'; name: string }
  | { t: 'pong'; c: number; st: number }
  | { t: 'feed'; html: string }
  | { t: 'err'; msg: string; fatal?: boolean }
  | { t: 'notice'; text: string }   // 管理员公告（v9.9）
  | { t: 'chat'; m: ChatMsg } | { t: 'chatHist'; l: ChatMsg[] };   // 聊天（v9.10）：一条新消息 / 进房间时的最近记录

/** 技能物件：屏障 [x,y,z,nx,nz,举着]、穹顶 [x,y,z,r,剩余]、信标 [x,y,z,剩余,治疗]、纳米无人机 [目标键,剩余]、炮台 [状态,x,y,z,t,朝向,生命]、
 *  光束 [白鹭的键, 'a' 连着队友 / 'e' 打敌人, 目标]、解析（全队打弱点加成）剩余秒数 */
export interface Gear { bar?: number[]; dome?: number[]; bea?: number[]; nano?: [string, number]; tur?: number[]; beam?: [string, string, string | number]; wk?: number }
/** 一条聊天（v9.10）：sys = 系统消息（谁进来了、谁掉线了、管理员公告），slot = -1 */
export interface ChatMsg { id: number; t: number; slot: number; name: string; guest: boolean; text: string; sys?: boolean; hero?: string }
export const CHAT_MAX = 100;   // 一条最多多少字
/** 保留 n 位小数（缩短 JSON） */
export const rd = (v: number, k = 100) => Math.round(v * k) / k;
