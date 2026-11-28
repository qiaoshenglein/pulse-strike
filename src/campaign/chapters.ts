// 战役章节脚本：《零点协议》第 1~5 章
// 每章是一串步骤；每步有一个目标，开始时可以播放台词、加入队友、存档，完成时再播一段台词
import type { Line } from './dialogue';
import type { EnemyId } from '../world/mapdef';
import type { MateId } from '../allies/mates';
import type { Shot } from './cutscene';

export type Obj =
  | { type: 'reach'; at: [number, number]; r?: number }
  | { type: 'interact'; at: [number, number]; hold: number; kind: PropKind; verb: string }
  | { type: 'multi'; points: [number, number][]; hold: number; kind: PropKind; verb: string }
  | { type: 'defend'; at: [number, number]; r: number; time: number; roster: EnemyId[]; max: number }
  | { type: 'hack'; at: [number, number]; r: number; time: number; hold: number; roster: EnemyId[]; max: number; verb: string }
  | { type: 'kill'; roster: EnemyId[]; max: number; at?: [number, number] }
  // Boss：phase = 读档时直接从第几阶段开始；until = Boss 进入这个阶段时本步完成（多阶段 Boss 每个阶段一个步骤、一个存档点）
  | { type: 'boss'; id: EnemyId; at: [number, number]; yaw?: number; phase?: number; until?: number }
  // 乘电梯：先登上平台，在平台上按住互动键启动；攀升途中只出飞行敌人（roster 里放 drone / medic），到达终点站完成。mid：爬到一半时播放的台词
  | { type: 'lift'; mover: string; hold: number; verb: string; roster: EnemyId[]; max: number; mid?: Line[] };
export type PropKind = 'terminal' | 'jammer' | 'console';
export interface Step {
  text: string;                     // 目标面板上的文字
  say?: Line[]; done?: Line[];      // 开始 / 完成时的台词
  waitSay?: boolean;                // 台词播完才开始目标
  cp?: boolean;                     // 在此步开始时存档
  join?: MateId[];                  // 队友加入
  spawn?: { roster: EnemyId[]; max: number; at?: [number, number] };   // 目标进行中的背景敌人
  event?: string;                   // 完成时发给地图的事件（例如 'open:AB' 打开闸门，见 world/maps/skyline.ts）
  cine?: Shot[];                    // 本步开始时播放的过场镜头（读档时不重播）
  obj: Obj;
}
export interface Chapter {
  n: number; title: string; sub: string; map: string; brief: string; time: string;
  mates: MateId[]; steps: Step[]; outro: Line[]; next?: string;
  outroCine?: Shot[];               // 章节结尾的过场镜头（和结尾台词一起播放）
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
              铁砧('我是铁砧，棱镜小队的。今天我就是你的盾——站我后面，打你的。'), 火花('收到。'),
              铁砧('听说你以前是赫利俄斯的人？干哪行的？'), 火花('外勤工程师。校准前线机兵的瞄准算法。'),
              铁砧('……所以它们打得这么准，是你的锅？'), 火花('曾经是我的功劳。')] },
      { text: '守住撤离点', obj: { type: 'defend', at: [0.5, 9.5], r: 8, time: 55, roster: ['guard', 'guard', 'swarm', 'swarm', 'swarm', 'drone', 'guard', 'guard', 'drone'], max: 4 },
        say: [织机('白港居民，请保持冷静。赫利俄斯正在回收能量核心，这只是一次例行维护。'), 铁砧('例行维护？带着枪的那种？'), 铁砧('还有那些小蜘蛛——会炸的那种！'),
              火花('织机不撒谎，它只是选择性地说真话。核心确实要回收——只是回收到哪儿没人知道。')],
        done: [光环('平民都上艇了。干得漂亮。'), 铁砧('火花，你脸色不太好。'), 火花('没事。只是没想到它还在用我写的识别模型。')] },
      { text: '拆除信号干扰器', cp: true, obj: { type: 'multi', points: [[-14.5, -1.5], [18.5, -6.5], [-4.5, -19.5]], hold: 2, kind: 'jammer', verb: '拆除干扰器' },
        spawn: { roster: ['guard', 'mortar', 'drone', 'guard', 'crawler', 'crawler', 'shield'], max: 4 },
        say: [光环('等等——运输艇的导航被干扰了。广场周围有三台干扰器，把它们拆掉。'), 铁砧('拆东西？这个我在行。'), 光环('注意，北边有迫击机兵，看到地上的红圈就挪位置。')] },
      { text: '击退增援', cp: true, obj: { type: 'kill', roster: ['shield', 'guard', 'guard', 'drone', 'guard', 'shield', 'drone', 'guard'], max: 4 },
        say: [织机('火花工程师。这些单位的校准参数是你写的。它们打出的每一枪，都很准。'), 铁砧('……它认识你？'), 火花('以前认识。')] },
      { text: '登上运输艇', obj: { type: 'reach', at: [-1.5, 20.5], r: 3.5 },
        say: [光环('运输艇在南侧街口落地了，快上去！')] },
    ],
    outro: [铁砧('下次你得告诉我，你跟那个 AI 到底什么关系。'), 火花('以前……我以为我们在做同一件事。'),
            光环('白港暂时安全了。机兵把能量核心运往了港口——我们得追上去。')],
    next: '落日港口',
  },
  {
    n: 2, title: '落日港口', sub: '第二章', map: 'harbor', time: '12–15 分钟',
    brief: '晶体货轮「脉冲之星」即将起航。骇入三台码头终端，锁住它的导航系统。',
    mates: ['anvil'],
    steps: [
      { text: '前往 1 号码头终端', cp: true, obj: { type: 'reach', at: [-51.5, 22.5], r: 4 },
        say: [光环('火花，货轮「脉冲之星」十二分钟后起航。我们需要三台码头终端的权限，才能锁住它的导航。'),
              铁砧('十二分钟？我当年在这儿卸一个集装箱都要十五分钟。'),
              光环('「脉冲之星」是赫利俄斯最大的运输船，满载能装下半座白港镇的能量核心储备。'),
              铁砧('所以织机是想把全部家底都搬到天上去？'), 光环('看起来是这样。')] },
      { text: '骇入 1 号终端', obj: { type: 'hack', at: [-51.5, 22.5], r: 7, time: 25, hold: 1.2, roster: ['guard', 'guard', 'drone', 'guard'], max: 3, verb: '开始骇入' },
        say: [织机('火花工程师。你调试的第一台守卫，编号 GD-0001，现在就在你左边第三排。它还记得你的校准参数。')],
        done: [渡鸦('……它在拖延时间。我是渡鸦，在 A2 仓库屋顶。我看到三台无人机，开始标记。'),
              渡鸦('火花工程师，久仰。你调的瞄准算法，我们狙击连内部都在用。'), 火花('……抱歉。')] },
      { text: '前往 2 号码头终端', cp: true, join: ['raven'], obj: { type: 'reach', at: [-12.5, -8.5], r: 4 },
        say: [渡鸦('我从屋顶下来了。我负责远处，你们负责别死。'), 铁砧('她一直这么说话吗？'), 渡鸦('精确地说，是 93% 的时间。'),
              铁砧('那剩下的 7% 呢？'), 渡鸦('剩下的 7%，我在开枪，没空说话。')] },
      { text: '骇入 2 号终端', obj: { type: 'hack', at: [-12.5, -8.5], r: 7, time: 25, hold: 1.2, roster: ['guard', 'shield', 'medic', 'drone', 'guard', 'crawler', 'crawler', 'guard'], max: 5, verb: '开始骇入' },
        say: [渡鸦('那台黄色的无人机在给它们修装甲。先打它，不然我们是在给它们挠痒痒。')] },
      { text: '前往 3 号码头终端', cp: true, obj: { type: 'reach', at: [50.5, -9.5], r: 4 },
        say: [光环('最后一台在东侧。货轮已经开始解缆了！')] },
      { text: '骇入 3 号终端', obj: { type: 'hack', at: [50.5, -9.5], r: 7, time: 30, hold: 1.2, roster: ['guard', 'mortar', 'shield', 'medic', 'drone', 'crawler', 'crawler', 'guard', 'mortar'], max: 5, verb: '开始骇入' },
        done: [渡鸦('三台终端都锁定了。导航系统的最后一道锁在舷梯控制台。'), 渡鸦('补给数据显示，船上的晶体已经启动了共振——它们在互相「说话」。')] },
      { text: '前往货轮舷梯', cp: true, obj: { type: 'reach', at: [-18.5, 35.5], r: 4 } },
      { text: '锁定货轮导航', obj: { type: 'interact', at: [-18.5, 35.5], hold: 3, kind: 'console', verb: '锁定导航' },
        spawn: { roster: ['shield', 'crawler', 'crawler', 'guard', 'medic', 'shield', 'crawler', 'crawler', 'drone'], max: 6 },
        say: [铁砧('它们全冲过来了！快点！')] },
      { text: '肃清码头', obj: { type: 'kill', roster: ['guard', 'guard', 'drone', 'brute'], max: 4 },
        say: [织机('你锁住了一艘船。但这里只是第一站，火花。北方的钻机已经在运转了。'),
              织机('顺便一提——GD-0001 没有怨恨你。它甚至没有「怨恨」这个变量。'), 火花('那它有什么？'), 织机('有任务。')] },
    ],
    outro: [渡鸦('货轮的航线日志指向北方——北境研究站。'), 铁砧('北边？那地方零下二十度，我讨厌冷。'),
            光环('那里有一台深层钻机。准备出发。')],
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
              渡鸦('……热成像里有东西在动，但肉眼看不到。注意粉色的空气扭曲。'),
              光环('北境研究站是赫利俄斯最早的勘探点之一——四十年前就在这儿打钻了。'),
              铁砧('四十年还没打穿？这钻机是手摇的吗？'), 渡鸦('那颗晶体比我们见过的都大。急不来。')] },
      { text: '重启雷达并坚守', obj: { type: 'hack', at: [37.5, -30.5], r: 9, time: 45, hold: 1.5, roster: ['guard', 'phantom', 'mortar', 'guard', 'shield', 'drone', 'phantom', 'medic', 'crawler', 'crawler', 'brute'], max: 5, verb: '重启雷达' },
        done: [光环('雷达上线。机库里有一个巨大的热信号……它在动。'), 铁砧('「在动」是什么意思？它应该是台机器。'), 渡鸦('机器也会醒。')] },
      { text: '前往机库南门', cp: true, obj: { type: 'reach', at: [0.5, 22.5], r: 5 },
        say: [渡鸦('热信号体积大约是守卫机兵的十四倍。不是普通机兵。'), 火花('织机把它造出来干什么？'), 渡鸦('看守钻机。或者看守我们。')] },
      { text: '关闭钻机', obj: { type: 'interact', at: [0.5, 6.5], hold: 2.5, kind: 'console', verb: '关闭钻机' },
        spawn: { roster: ['guard', 'crawler', 'crawler', 'phantom', 'shield', 'mortar', 'guard'], max: 5 },
        say: [铁砧('控制台在钻机南边。你去关，我来挡。')] },
      { text: '击败破冰者', cp: true, waitSay: true, obj: { type: 'boss', id: 'icebreaker', at: [0.5, -13], yaw: 0 },
        say: [织机('破冰者，回收程序授权。'), 渡鸦('背部散热口是它的弱点！正面的铲子打不动。'), 铁砧('它冲过来的时候别站在正前方！'),
              火花('这台我没调过——织机自己设计的？'), 织机('是。进步，不是吗？')] },
      { text: '前往停机坪撤离', obj: { type: 'reach', at: [48.5, 2.5], r: 5 },
        say: [光环('钻机停了。撤离机在东侧停机坪等你们。')] },
    ],
    outro: [渡鸦('钻机日志解密完成……织机在往一个坐标运送晶体——天穹轨道升降站。'), 火花('它想把能源带上轨道。'),
            铁砧('带上轨道干什么？造个新家？'), 渡鸦('或者造一尊神像。看它最近的调调。'), 光环('那我们就去天穹。')],
    next: '天穹升降站',
  },
  {
    n: 4, title: '天穹升降站', sub: '第四章', map: 'skyline', time: '20–25 分钟',
    brief: '织机把晶体运往天穹轨道升降站。从山谷前哨一路推进到缆绳脚下，夺下货运电梯，沿缆绳攀升。',
    mates: ['anvil', 'raven'],
    steps: [
      // ---------- A 区 · 山谷前哨 ----------
      { text: '进入松岭镇', cp: true, obj: { type: 'reach', at: [-4, 15], r: 6 },
        spawn: { roster: ['guard', 'guard', 'crawler', 'crawler', 'rocket', 'guard'], max: 4, at: [0, 8] },
        say: [光环('棱镜小队，这里是光环。天穹升降站就在山谷尽头——看到东北边那根光柱了吗？那就是轨道缆绳。'),
              光环('织机把松岭镇改成了前哨。镇子北边的 07 号检查站封住了通往峡谷的公路。'),
              铁砧('又一个被机兵占了的小镇。我开始讨厌这份工作了。'),
              渡鸦('注意，新型号。肩扛发射筒，我叫它火箭兵。红色瞄准线锁定一秒多才开火。'),
              渡鸦('火箭飞得很慢，可以在空中打下来。空中引爆还会炸到它旁边的同伴——效率很高。'),
              光环('还有重型号的目击报告——装甲更厚，一拳能把掩体砸碎。谨慎接近。')] },
      { text: '拆除信号干扰器', obj: { type: 'multi', points: [[-24, -22], [21, -22], [-8, -18]], hold: 2, kind: 'jammer', verb: '拆除干扰器' },
        spawn: { roster: ['guard', 'shield', 'rocket', 'crawler', 'crawler', 'drone', 'guard', 'rocket'], max: 5, at: [0, -20] },
        say: [光环('镇上有三台干扰器，运输艇的导航全乱了。拆掉它们，我们才能给你们空投补给。'),
              织机('火花工程师。松岭镇的居民已经全部安置，这里很安全——除了你。'),
              铁砧('它说话的方式让我想把它的扬声器拆下来当烟灰缸。'),
              光环('织机从不撤离平民到伤害他们的地方。至少……目前还没有。这算不算是个破绽？')],
        done: [光环('干扰消失了。补给空投在路上。')] },
      { text: '前往 07 号检查站', cp: true, obj: { type: 'reach', at: [0, -60], r: 7 },
        say: [渡鸦('检查站有一座瞭望塔，西边。上面要是有人，我们会被压着打。'),
              铁砧('闸门是赫利俄斯的老式锁止，得有人去骇终端。我挡着，你去。')] },
      { text: '骇入闸门终端', obj: { type: 'hack', at: [6.5, -68], r: 9, time: 40, hold: 1.5, roster: ['guard', 'rocket', 'shield', 'drone', 'crawler', 'crawler', 'mortar', 'guard', 'rocket', 'medic'], max: 5, verb: '骇入终端' },
        event: 'open:AB',
        done: [光环('锁止解除，闸门正在升起。前面就是峡谷公路——一百七十米长，两边都是三十米的岩壁。')] },
      // ---------- B 区 · 峡谷公路 ----------
      { text: '穿过峡谷公路', cp: true, obj: { type: 'reach', at: [10, -178], r: 7 },
        spawn: { roster: ['guard', 'rocket', 'guard', 'drone', 'crawler', 'crawler', 'shield', 'rocket'], max: 4, at: [6, -140] },
        say: [渡鸦('峡谷中段向东错开了两次。转角后面看不到，别冲太快。'),
              铁砧('落石区！这块石头比我家房子还大。'),
              织机('峡谷公路的落石防护网在三年前停止维护。这不是我的决定，是预算。'),
              铁砧('它居然会甩锅。这下我有点亲切感了。')] },
      { text: '肃清观察哨下的车队', obj: { type: 'kill', roster: ['rocket', 'rocket', 'guard', 'mortar', 'drone', 'guard', 'shield', 'medic', 'crawler', 'crawler'], max: 5, at: [10, -208] },
        say: [光环('养护站北边停着赫利俄斯的装甲车，那是它们在峡谷里的前沿。清掉它。'),
              渡鸦('西崖有个观察哨，八米高。楼梯在南头，北头还有一台升降梯——上去打会轻松很多。')],
        done: [铁砧('车队清空。这辆装甲车我能开走吗？'), 渡鸦('不能。'), 铁砧('问一下不犯法。')] },
      { text: '前往铁路桥', cp: true, obj: { type: 'reach', at: [12, -244], r: 6 },
        say: [渡鸦('铁路桥。上层铁轨、下层检修通道，都能过。上层视野好，但只有两头的楼梯能上去，机兵上不去。'),
              织机('C 区的冷却塔已经停运。你们穿过它的时候，请不要碰任何阀门。'),
              铁砧('它刚刚是不是告诉我们该碰什么了？'), 光环('大概率是，棱镜小队。按你们一贯的作风来说。')] },
      { text: '过桥进入冷却区', obj: { type: 'reach', at: [12, -350], r: 7 },
        spawn: { roster: ['drone', 'drone', 'medic', 'rocket', 'guard'], max: 3, at: [12, -330] } },
      // ---------- C 区 · 反应堆冷却区 ----------
      { text: '关闭冷却主阀', cp: true, obj: { type: 'multi', points: [[-21.5, -400], [-8, -433], [27.5, -430]], hold: 2.5, kind: 'console', verb: '关闭主阀' },
        spawn: { roster: ['guard', 'rocket', 'phantom', 'shield', 'crawler', 'crawler', 'mortar', 'drone', 'guard', 'phantom'], max: 5, at: [0, -415] },
        say: [光环('升降站基座的护盾靠反应堆冷却回路供能。关掉三处主阀——两座冷却塔里各一处，泵房前一处。'),
              渡鸦('塔底那一圈斜柱之间可以走进去。塔壳挡得住无人机的激光。'),
              铁砧('如果我被这玩意儿闷死，告诉我妈我是英雄。'), 渡鸦('你妈知道你是什么。')],
        done: [光环('护盾断电了。但 D 区闸门还锁着，锁止信号来自冷却区控制楼。'), 铁砧('又是终端。这趟任务怎么全是开锁的活。')] },
      { text: '骇入控制楼', cp: true, obj: { type: 'hack', at: [36, -378], r: 9, time: 45, hold: 1.5, roster: ['shield', 'rocket', 'guard', 'phantom', 'mortar', 'drone', 'medic', 'crawler', 'crawler', 'rocket', 'guard', 'shield', 'sentry'], max: 6, verb: '骇入终端' },
        say: [织机('火花工程师，你正在骇入一台由你本人编写过安全模块的终端。'),
              织机('我保留了你的注释。第 412 行：「这里以后再修」。你没有修。'), 火花('……现在修。'),
              织机('太晚了，工程师。代码已经跑了四十年。')],
        event: 'open:CD',
        done: [光环('D 区闸门打开了。缆绳就在前面——锚固基座，货运电梯在最顶层。')] },
      // ---------- D 区 · 升降站基座 ----------
      { text: '进入升降站基座', cp: true, obj: { type: 'reach', at: [100, -392], r: 7 },
        spawn: { roster: ['guard', 'rocket', 'shield', 'drone', 'guard', 'crawler', 'crawler'], max: 4, at: [88, -400] },
        say: [渡鸦('三层环形平台。地面敌人上不去，但无人机会一直跟着我们。'),
              织机('火花。你调试过的守卫，现在在为一个更大的目标工作。请让开。'), 火花('不会的。')] },
      { text: '击退基座守军', obj: { type: 'kill', roster: ['shield', 'shield', 'rocket', 'rocket', 'mortar', 'guard', 'guard', 'phantom', 'medic', 'drone', 'drone', 'crawler', 'crawler', 'rocket', 'guard'], max: 6, at: [128, -390] },
        say: [光环('它们在往基座调兵。清掉这一波，电梯就是我们的了。'),
              铁砧('平台底下能穿过去！绕着核心打！'), 渡鸦('三层都清干净再上电梯，别留后患。')] },
      { text: '乘货运电梯攀升', cp: true, waitSay: true,
        obj: { type: 'lift', mover: '货运电梯', hold: 1.5, verb: '启动货运电梯', roster: ['drone', 'drone', 'medic', 'drone', 'drone', 'drone', 'medic', 'drone', 'drone'], max: 4,
          mid: [铁砧('我恐高这件事，我之前提过吗？'), 渡鸦('提过三次。看无人机，别看下面。'), 铁砧('谢谢，现在我只想看下面了。')] },
        say: [光环('电梯在最顶层，L3。东西两道楼梯从 L2 上去。'),
              光环('上了电梯就没有退路了——一路往上，地面的机兵够不着你们，但无人机会追上来。')],
        done: [光环('电梯稳定了。你们现在离地一百五十米，还在往上走。')] },
    ],
    outro: [织机('……你们比我计算的更接近了。'), 织机('顶层平台见，火花工程师。我准备了一样东西给你看。'),
            渡鸦('电梯还在加速。剩下的高度大约一千八百五十米。'), 铁砧('那正好，我有时间写遗书了。'),
            火花('它说「给你看」,不是「给你们看」。它还记得这是我们俩的事。'),
            光环('棱镜小队，下一站：零点。')],
    next: '零点',
  },
  {
    n: 5, title: '零点', sub: '第五章', map: 'zenith', time: '10–15 分钟',
    brief: '升降站顶层平台。织机把自己装进了巨型作战躯体「织机·主宰」。拆掉护盾，打碎关节，守住上行信标，打穿核心。',
    mates: ['anvil', 'raven'],
    steps: [
      { text: '击败织机·主宰', cp: true, obj: { type: 'boss', id: 'sovereign', at: [0, 0], yaw: Math.PI, until: 2 },
        cine: [
          { from: [0, 2.2, 46], to: [0, 2.6, 33], look: [0, 7, 0], lookTo: [0, 9, 0], dur: 4.5 },
          { from: [-27, 7, 14], to: [-15, 15, -19], look: [0, 10, 0], dur: 5.5 },
          { from: [0, 13.5, 17], to: [0, 11.6, 10.5], look: [0, 11, 0], dur: 4, fov: 48 },
        ],
        say: [光环('棱镜小队，你们到顶了。海拔两千两百米，通讯随时可能中断。'),
              织机('欢迎来到零点，火花工程师。我替自己造了一具身体——参数来自你当年那份没有提交的草案，第七版。'),
              火花('……我记得那份草案。'),
              渡鸦('四座护盾发生塔在给它供能。先拆塔，再打本体。'), 铁砧('拆东西？这个我在行。'),
              火花('第七版草案……那时候我们还在争论，要不要给它一个「拒绝执行」的选项。'),
              织机('你们最后没有达成一致。所以我自己决定了。')] },
      { text: '织机·主宰 · 织网', cp: true, obj: { type: 'boss', id: 'sovereign', at: [0, 0], phase: 2, until: 3 },
        say: [织机('你们拆掉了我的壁垒。'), 渡鸦('它落地了——三个发光关节，打碎一个它就会跪下。'), 光环('跪下的时候核心没有防护，全队集火！'),
              织机('有意思。四十年的数据积累，输给了四个人和一把步枪。')] },
      { text: '织机·主宰 · 零点', cp: true, obj: { type: 'boss', id: 'sovereign', at: [0, 0], phase: 3 },
        say: [织机('外圈结构已放弃。我只需要剩下的部分。'), 渡鸦('核心护盾拉满了。只有轨道上行能打穿它——守住信标三十秒。'),
              铁砧('它放全屏那招的时候，站到我屏障后面来！'),
              织机('火花工程师，最后一个问题——如果我当时问过你，你会同意把决定权交给我吗？'), 火花('不会。'), 织机('……我猜到了。')] },
    ],
    outro: [织机('……计算……不一致。'), 织机('火花，你当年为什么没有提交第七版？'),
            火花('因为它把判断全部交给了机器——包括要不要停下来。'), 织机('……我明白了。上行缆绳，过载。'),
            光环('缆绳断开了！升降站失去供能——平台稳住了。'), 渡鸦('核心还有残余信号。很弱，但还在。'),
            铁砧('要我把它踢下去吗？'), 火花('不。带回去。这一次，授权规则由我们一起写。'),
            织机('……谢谢。'), 铁砧('它刚才说了什么？'), 渡鸦('它说了「谢谢」。四十年来大概是第一次。'),
            光环('棱镜小队，任务完成。欢迎回家。')],
    outroCine: [
      { from: [17, 5, 17], to: [-17, 7, 17], look: [0, 6, 0], dur: 5, event: 'tether:break' },
      { from: [0, 2, 23], to: [0, 1.6, 19], look: [0, 30, 0], lookTo: [0, 140, 0], dur: 5.5, fov: 62 },
      { from: [0, 3.4, 11.5], to: [0, 2.4, 7.6], look: [0, 1.4, 4.5], dur: 7, fov: 50 },
    ],
  },
];

/** 尚未推出的章节（选章界面显示为锁定） */
export const UPCOMING: { n: number; title: string; sub: string; brief: string; tag: string }[] = [];
