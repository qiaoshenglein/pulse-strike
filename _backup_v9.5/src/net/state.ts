import type { MoveCmd } from '../game/player';

// 联网状态（M5）：这台机器在联网里的角色，以及游戏代码里少数几个「联网时换一种做法」的接口
//   off    单机（默认，所有代码和原来一样）
//   server 权威服务器：跑全部规则；本机玩家（player）由房主的输入指令驱动，其他人是 RemoteActor
//   client 客户端：本机玩家先在本地预测移动，其他角色 / 敌人 / 电梯都按服务器快照显示；伤害、生成、击毁只听服务器的
export const net = {
  role: 'off' as 'off' | 'server' | 'client',
  /** M5b 测试：真人无敌（敌人照常开火，但真人不掉血、不倒地）。M5c 做完伤害同步后关掉 */
  god: false,
  /** 客户端正在应用服务器的状态：只有这时才允许生成 / 击毁敌人 */
  applying: false,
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
};
