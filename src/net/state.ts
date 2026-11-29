import type { MoveCmd } from '../game/player';
import type { Actor } from '../game/actors';
import type { Vec3 } from '../core/util';

// 联网状态（M5）：这台机器在联网里的角色，以及游戏代码里少数几个「联网时换一种做法」的接口
//   off    单机（默认，所有代码和原来一样）
//   server 权威服务器：跑全部规则；本机玩家（player）由房主的输入指令驱动，其他人是 RemoteActor
//   client 客户端：本机玩家先在本地预测移动，其他角色 / 敌人 / 电梯都按服务器快照显示；伤害、生成、击毁只听服务器的
export const net = {
  role: 'off' as 'off' | 'server' | 'client',
  /** 测试用：真人无敌（敌人照常开火，但真人不掉血、不倒地）。服务器加 --god 打开；M5c 起默认关 */
  god: false,
  /** 客户端正在应用服务器的状态：只有这时才允许生成 / 击毁敌人 */
  applying: false,
  /** PVP 对战中(服务器:room.pvp 为真;客户端:收到 start 消息的 chapter<0 时设为真)。单机/合作联机恒为 false */
  pvp: false,
  /** 客户端:自己的座位号（net/client.ts 收到 welcome 消息时写入）。放在这里而不是 net/client.ts 自己导出，
   *  是因为 weapons/system.ts、game/pvpraycast.ts 这类模块已经被 net/client.ts 引用了，直接从 client.ts
   *  导出会形成循环引用；-1 = 没有联机 / 还没收到座位号 */
  mySlot: -1,
};
export const isClient = () => net.role === 'client';
export const isServer = () => net.role === 'server';

/** 联网接口：由 net/client.ts 或 server/ 设置；单机时全是 null */
export const netHooks = {
  /** 服务器：用房主发来的输入指令驱动本机玩家（替代读键盘）。参数是这一步的服务器 dt */
  drivePlayer: null as null | ((dt: number) => void),
  /** 客户端：本机玩家这一步的指令执行之前调用（量化成要发给服务器的数值）；返回这一步用的 dt */
  prepCmd: null as null | ((cmd: MoveCmd, dt: number) => number),
  /** 客户端：本机玩家走完一步后调用（记录这一步的指令，准备发给服务器） */
  afterPlayer: null as null | ((cmd: MoveCmd, dt: number) => void),
  /** 客户端：每步模拟开始时（本机玩家移动之前）—— 电梯按快照移动 */
  clientPre: null as null | ((dt: number) => void),
  /** 客户端：每步模拟结束时 —— 远端玩家、AI 队友按快照摆好 */
  clientPost: null as null | ((dt: number) => void),
  /** 地图事件（开闸门之类）：服务器上发生时转发给客户端 */
  mapEvent: null as null | ((name: string) => void),
  /** 服务器：真人受伤（实际扣掉的血量） —— 发「受伤」事件给他的客户端播画面效果 */
  onHurt: null as null | ((a: Actor, dmg: number, from: Vec3) => void),
  /** 客户端：开枪打中敌人 / 能量盾 / 火箭弹 —— 记下来报告给服务器（weapons/system.ts 调用） */
  reportHit: null as null | ((h: HitReport) => void),
  /** 服务器：把某个英雄（真人）的终极充满（第 5 章轨道上行完成）；没有这个英雄的真人就给房主 */
  fillUlt: null as null | ((hero: string) => void),
  /** 客户端：服务器读档了（联网测试机器人重置寻路） */
  onRetry: null as null | (() => void),
  /** 客户端：角色 → 联网键（纳米无人机的目标要告诉服务器是谁） */
  actorKey: null as null | ((a: Actor) => string),
};

/** 客户端开枪的一次命中（服务器检查后结算伤害） */
export interface HitReport {
  w: number;          // 武器（weapons/defs.ts 的 WEAPONS 下标）
  nid: number;        // 敌人联网编号（打火箭弹时为 0）
  head: boolean; mul: number; shield: boolean; rocket: boolean;
  dist: number; charge: number;   // 距离（霰弹衰减）、电磁狙击蓄力 0~1
  o: Vec3; p: Vec3;   // 射线起点（相机）、命中点
}
/** 客户端：本机玩家刚放的技能，下一批输入一起发给服务器（heroes/abilities.ts 写入） */
export interface CastEv { k: string; at?: number[]; v?: number[]; tgt?: string; o?: number[]; d?: number[] }
export const castQueue: CastEv[] = [];
