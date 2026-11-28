// 战役章节脚本：《零点协议》第 1~3 章（第 4、5 章将在 v8 / v9 加入）
// 每章是一串步骤；每步有一个目标，开始时可以播放台词、加入队友、存档，完成时再播一段台词
import type { Line } from './dialogue';
import type { EnemyId } from '../world/mapdef';
import type { MateId } from '../allies/mates';

export type Obj =
  | { type: 'reach'; at: [number, number]; r?: number }
  | { type: 'interact'; at: [number, number]; hold: number; kind: PropKind; verb: string }
  | { type: 'multi'; points: [number, number][]; hold: number; kind: PropKind; verb: string }
  | { type: 'defend'; at: [number, number]; r: number; time: number; roster: EnemyId[]; max: number }
  | { type: 'hack'; at: [number, number]; r: number; time: number; hold: number; roster: EnemyId[]; max: number; verb: string }
  | { type: 'kill'; roster: EnemyId[]; max: number; at?: [number, number] }
  | { type: 'boss'; id: EnemyId; at: [number, number]; yaw?: number };
export type PropKind = 'terminal' | 'jammer' | 'console';
export interface Step {
  text: string;                     // 目标面板上的文字
  say?: Line[]; done?: Line[];      // 开始 / 完成时的台词
  waitSay?: boolean;                // 台词播完才开始目标
  cp?: boolean;                     // 在此步开始时存档
  join?: MateId[];                  // 队友加入
  spawn?: { roster: EnemyId[]; max: number; at?: [number, number] };   // 目标进行中的背景敌人
  obj: Obj;
}
export interface Chapter {
  n: number; title: string; sub: string; map: string; brief: string; time: string;
  mates: MateId[]; steps: Step[]; outro: Line[]; next?: string;
}
const 光环 = (text: string): Line => ({ who: '光环', text }), 铁砧 = (text: string): Line => ({ who: '铁砧', text });
const 渡鸦 = (text: string): Line => ({ who: '渡鸦', text }), 织机 = (text: string): Line => ({ who: '织机', text });
const 火花 = (text: string): Line => ({ who: '火花', text });

export const CHAPTERS: Chapter[] = [
  {
    n: 1, title: '白港镇', sub: '第一章', map: 'plaza', time: '8–10 分钟',
    brief: '赫利俄斯防卫网络失控，机兵越过了白港镇广场。掩护平民撤离，弄清楚它们想要什么。',
    mates: ['anvil'],
    steps: [
      { text: '前往撤离点', cp: true, obj: { type: 'reach', at: [0.5, 9.5], r: 4 },
        say: [光环('火花，听得见吗？广场上还有三十多个平民没撤出去。运输艇四分钟后到，守住撤离点。'),
              铁砧('我是铁砧，棱镜小队的。今天我就是你的盾——站我后面，打你的。'), 火花('收到。')] },
      { text: '守住撤离点', obj: { type: 'defend', at: [0.5, 9.5], r: 8, time: 55, roster: ['guard', 'guard', 'crawler', 'crawler', 'drone', 'guard', 'guard', 'drone'], max: 4 },
        say: [织机('白港居民，请保持冷静。赫利俄斯正在回收能量核心，这只是一次例行维护。'), 铁砧('例行维护？带着枪的那种？'), 铁砧('还有那些小蜘蛛——会炸的那种！')],
        done: [光环('平民都上艇了。干得漂亮。')] },
      { text: '拆除信号干扰器', cp: true, obj: { type: 'multi', points: [[-14.5, -1.5], [18.5, -6.5], [-4.5, -19.5]], hold: 2, kind: 'jammer', verb: '拆除干扰器' },
        spawn: { roster: ['guard', 'mortar', 'drone', 'guard', 'crawler', 'crawler', 'shield'], max: 4 },
        say: [光环('等等——运输艇的导航被干扰了。广场周围有三台干扰器，把它们拆掉。'), 铁砧('拆东西？这个我在行。'), 光环('注意，北边有迫击机兵，看到地上的红圈就挪位置。')] },
      { text: '击退增援', cp: true, obj: { type: 'kill', roster: ['shield', 'guard', 'guard', 'drone', 'guard', 'shield', 'drone', 'guard'], max: 4 },
        say: [织机('火花工程师。这些单位的校准参数是你写的。它们打出的每一枪，都很准。'), 铁砧('……它认识你？'), 火花('以前认识。')] },
      { text: '登上运输艇', obj: { type: 'reach', at: [-1.5, 20.5], r: 3.5 },
        say: [光环('运输艇在南侧街口落地了，快上去！')] },
    ],
    outro: [铁砧('下次你得告诉我，你跟那个 AI 到底什么关系。'), 光环('白港暂时安全了。机兵把能量核心运往了港口——我们得追上去。')],
    next: '落日港口',
  },
  {
    n: 2, title: '落日港口', sub: '第二章', map: 'harbor', time: '12–15 分钟',
    brief: '晶体货轮「脉冲之星」即将起航。骇入三台码头终端，锁住它的导航系统。',
    mates: ['anvil'],
    steps: [
      { text: '前往 1 号码头终端', cp: true, obj: { type: 'reach', at: [-51.5, 22.5], r: 4 },
        say: [光环('火花，货轮「脉冲之星」十二分钟后起航。我们需要三台码头终端的权限，才能锁住它的导航。'),
              铁砧('十二分钟？我当年在这儿卸一个集装箱都要十五分钟。')] },
      { text: '骇入 1 号终端', obj: { type: 'hack', at: [-51.5, 22.5], r: 7, time: 25, hold: 1.2, roster: ['guard', 'guard', 'drone', 'guard'], max: 3, verb: '开始骇入' },
        say: [织机('火花工程师。你调试的第一台守卫，编号 GD-0001，现在就在你左边第三排。它还记得你的校准参数。')],
        done: [渡鸦('……它在拖延时间。我是渡鸦，在 A2 仓库屋顶。我看到三台无人机，开始标记。')] },
      { text: '前往 2 号码头终端', cp: true, join: ['raven'], obj: { type: 'reach', at: [-12.5, -8.5], r: 4 },
        say: [渡鸦('我从屋顶下来了。我负责远处，你们负责别死。'), 铁砧('她一直这么说话吗？'), 渡鸦('精确地说，是 93% 的时间。')] },
      { text: '骇入 2 号终端', obj: { type: 'hack', at: [-12.5, -8.5], r: 7, time: 25, hold: 1.2, roster: ['guard', 'shield', 'medic', 'drone', 'guard', 'crawler', 'crawler', 'guard'], max: 5, verb: '开始骇入' },
        say: [渡鸦('那台黄色的无人机在给它们修装甲。先打它，不然我们是在给它们挠痒痒。')] },
      { text: '前往 3 号码头终端', cp: true, obj: { type: 'reach', at: [50.5, -9.5], r: 4 },
        say: [光环('最后一台在东侧。货轮已经开始解缆了！')] },
      { text: '骇入 3 号终端', obj: { type: 'hack', at: [50.5, -9.5], r: 7, time: 30, hold: 1.2, roster: ['guard', 'mortar', 'shield', 'medic', 'drone', 'crawler', 'crawler', 'guard', 'mortar'], max: 5, verb: '开始骇入' },
        done: [渡鸦('三台终端都锁定了。导航系统的最后一道锁在舷梯控制台。')] },
      { text: '前往货轮舷梯', cp: true, obj: { type: 'reach', at: [-18.5, 35.5], r: 4 } },
      { text: '锁定货轮导航', obj: { type: 'interact', at: [-18.5, 35.5], hold: 3, kind: 'console', verb: '锁定导航' },
        spawn: { roster: ['shield', 'crawler', 'crawler', 'guard', 'medic', 'shield', 'crawler', 'crawler', 'drone'], max: 6 },
        say: [铁砧('它们全冲过来了！快点！')] },
      { text: '肃清码头', obj: { type: 'kill', roster: ['guard', 'guard', 'drone'], max: 4 },
        say: [织机('你锁住了一艘船。但这里只是第一站，火花。北方的钻机已经在运转了。')] },
    ],
    outro: [渡鸦('货轮的航线日志指向北方——北境研究站。'), 光环('那里有一台深层钻机。准备出发。')],
    next: '北境研究站',
  },
  {
    n: 3, title: '北境研究站', sub: '第三章', map: 'arctic', time: '12–15 分钟',
    brief: '研究站的钻机正在开采一颗巨型晶体。恢复雷达、关闭钻机，小心机库里那个巨大的热信号。',
    mates: ['anvil', 'raven'],
    steps: [
      { text: '前往雷达塔', cp: true, obj: { type: 'reach', at: [37.5, -30.5], r: 6 },
        say: [光环('暴风雪会干扰通讯。先让雷达塔重新上线，我们才能看清基地里有什么。'),
              渡鸦('气温零下二十三度。铁砧，别舔栏杆。'), 铁砧('就一次！那是二十年前的事了！'),
              渡鸦('……热成像里有东西在动，但肉眼看不到。注意粉色的空气扭曲。')] },
      { text: '重启雷达并坚守', obj: { type: 'hack', at: [37.5, -30.5], r: 9, time: 45, hold: 1.5, roster: ['guard', 'phantom', 'mortar', 'guard', 'shield', 'drone', 'phantom', 'medic', 'crawler', 'crawler'], max: 5, verb: '重启雷达' },
        done: [光环('雷达上线。机库里有一个巨大的热信号……它在动。')] },
      { text: '前往机库南门', cp: true, obj: { type: 'reach', at: [0.5, 22.5], r: 5 },
        say: [渡鸦('热信号体积大约是守卫机兵的十四倍。不是普通机兵。')] },
      { text: '关闭钻机', obj: { type: 'interact', at: [0.5, 6.5], hold: 2.5, kind: 'console', verb: '关闭钻机' },
        spawn: { roster: ['guard', 'crawler', 'crawler', 'phantom', 'shield', 'mortar', 'guard'], max: 5 },
        say: [铁砧('控制台在钻机南边。你去关，我来挡。')] },
      { text: '击败破冰者', cp: true, waitSay: true, obj: { type: 'boss', id: 'icebreaker', at: [0.5, -13], yaw: 0 },
        say: [织机('破冰者，回收程序授权。'), 渡鸦('背部散热口是它的弱点！正面的铲子打不动。'), 铁砧('它冲过来的时候别站在正前方！')] },
      { text: '前往停机坪撤离', obj: { type: 'reach', at: [48.5, 2.5], r: 5 },
        say: [光环('钻机停了。撤离机在东侧停机坪等你们。')] },
    ],
    outro: [渡鸦('钻机日志解密完成……织机在往一个坐标运送晶体——天穹轨道升降站。'), 火花('它想把能源带上轨道。'), 光环('那我们就去天穹。')],
    next: '天穹升降站（v8 推出）',
  },
];
/** 尚未推出的章节（选章界面显示为锁定） */
export const UPCOMING = [
  { n: 4, title: '天穹升降站', sub: '第四章', brief: '超大地图：山谷前哨、峡谷公路、反应堆冷却区、升降站基座，最后乘货运电梯攀升。', tag: 'v8 推出' },
  { n: 5, title: '零点', sub: '第五章', brief: '升降站顶层平台。织机·主宰，三阶段终极 Boss 战。', tag: 'v9 推出' },
];
