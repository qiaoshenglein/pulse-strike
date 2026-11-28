# PVP 对战模式 · 设计与落地方案 v0.1（已落地，待实测）

> **更新**：下方方案已经按原计划写入代码——`src/pvp/mode.ts`（比分/重生/死亡挂钩）、
> `src/game/pvpraycast.ts`（客户端对其他玩家的射线检测）、`server/net-server.ts` 的
> `startPvpRoom`/`endPvpRoom`/`processHits` 分支、`src/weapons/system.ts` 的 PVP 命中分支、
> `src/net/proto.ts`/`src/net/client.ts`/`src/net/ui.ts` 的协议与大厅 UI 改动全部完成，联机大厅
> 新增了"合作战役 / PVP 对战"切换。**本文档原先的方案描述保留在下面，作为代码的设计依据**；
> 未经编译和联机实测，建议按文末"验证方式"章节逐项确认后再对外发布。已知限制：
> 断线玩家在 PVP 开局时不会被 AI 接管（直接站着不动）；终极技能（白鹭"复苏"、渡鸦"解析"等）
> 没有为 PVP 重新适配，效果可能不符合预期；记分目前仍是文字播报（`feed()`），没有做计分板 UI。
>
> 本文档原说明：**地图已经完整实现并可用**(`src/world/maps/arena.ts`,
> 已注册到地图列表,id=`arena`);**联机对战逻辑经过完整调研和方案设计,但没有写入代码**。原因见下方
> 《为什么这次没有直接写代码》。本文档按本项目 `MULTIPLAYER.md` / `NETWORK.md` 一直采用的"方案先行、
> 分阶段实现并实测"的方式撰写,目的是让后续(无论是你自己、还是装好 Kiro 之后)可以直接按这份方案
> 落地,不需要重新调研一遍架构。

---

## 0. 为什么这次没有直接写代码

PVP 需要修改的核心文件,全部是整个项目里**耦合最深、被验证最多、风险最高**的几个:

| 文件 | 作用 | 风险点 |
|---|---|---|
| `server/net-server.ts`(68KB) | 权威服务器主逻辑 | 房间状态机、`startGame`/`endGame`、`processHits`、`tick()` 全部和"战役"深度耦合 |
| `src/weapons/system.ts` | 开火判定 `shootRay` | 单机、合作、战役共用同一份代码,是全项目被调用最多的函数之一 |
| `src/net/proto.ts` / `src/net/client.ts` | 联机协议与客户端收发 | 改协议格式牵动服务器和客户端两端同时改 |

我这边**没有终端 / 编译 / 联机实测能力**(见本轮工作开始前的说明),而这几个文件一旦改错:
- 轻则 PVP 跑不起来;
- 重则**连现有已经跑通并实测过的单机战役、4 人合作联机(v9.4~v9.10 的测试记录)一起跟着坏**,
  而我自己发现不了,只有你启动游戏才会发现。

所以这一项我按"调研到可以直接写代码的颗粒度,但不动风险最高的共享文件"的方式交付。下面第 1~6 节
就是可以直接照着写的实现方案,我已经把所有需要复用的现有机制(而不是另起一套)标注清楚。

---

## 1. 整体思路:尽量复用现有机制,新代码只做"胶水"

调研下来,项目里已经有的下列机制**刚好够用**,不需要新发明:

- **伤害/死亡**:`Actor.hurt(dmg, from)` 是通用接口,本机玩家(`player`)和远程玩家(`RemoteActor`)
  都已经实现好了,打别的玩家和打敌人走的是同一套调用方式。
- **死亡挂钩**:`hooks.actorDown(a): boolean` 正是"角色生命归零时怎么处理"的扩展点,战役用它做
  倒地/救援,PVP 只需要提供自己的实现(记分 + 安排重生),**不需要碰 `downed`/`spectating`
  状态机的任何既有逻辑**。
- **重生**:`RemoteActor.place(at, yaw)` 已经做好"满血复活、站起来、位置归位"。本机玩家用
  `resetPlayer(start, yaw)`(`game/player.ts`)效果一样。
- **技能**:`heroes/abilities.ts` 的技能系统只检查 `game.mode === 'play'`,不检查
  `campaign.active`,PVP 里把 `game.mode` 设成 `'play'` 技能就能正常用,不用额外处理。
- **地图加载**:`game/maploader.ts` 的 `loadMap(id)` 是通用的,只要地图在 `MAPS` 里注册好就能直接
  用(已经做好,见第 2 节)。
- **命中上报管道**:`weapons/system.ts` 的 `shootRay` → `report()` → `netHooks.reportHit` →
  客户端把命中塞进 `C2S 'in'` 消息的 `h: WireHit[]` 字段 → 服务器 `processHits()` 校验(射速、
  起点距离、穿墙)后结算伤害——这条管道本身跟"打的是敌人还是玩家"无关,**可以原样复用**,
  只需要约定一个新的编码规则区分目标类型(见第 4 节),不需要改协议格式。

---

## 2. 地图(已完成)

**文件**:`src/world/maps/arena.ts`,已注册到 `src/world/maps/index.ts`(`id: 'arena'`)。

- 直径约 70m 的对称竞技场,围绕中心点 **90° 旋转对称**。
- **中心高台**(直径 9m,高 2.6m,四条坡道上下,台下可绕后近战)作为地图焦点和视觉地标。
- **四个出生点**(东南西北,离中心 28m),导出为 `ARENA_SPAWNS`(含位置 + 朝向),专门给 PVP
  控制器用——不要用 `MapDef.groundSpawns`(那是敌人刷新点的字段,这里塞的是同样的四个点方便
  单人试图模式下预览,PVP 逻辑应该直接 `import { ARENA_SPAWNS } from '../world/maps/arena'`)。
- **三层交战节奏**:出生点凹字形掩体(近战依托)→ 中距离环形掩体带(8 个掩体点,中距交火)→
  四角狙击塔(高 4.5m,远距离点射)。
- 不生成 AI 敌人(`waves: [{ roster: [], maxActive: 0 }]`),敌人全部是其他玩家。
- 已经可以在单机"遭遇战"地图选择里选到(自由探索,没有敌人),可以先用这个方式预览空间布局是否
  满意,再决定要不要调整掩体位置。

---

## 3. 房间状态与模式切换

### 3.1 协议(`src/net/proto.ts`)

```ts
// LobbyInfo 新增一个字段
export interface LobbyInfo { room: string; state: 'lobby' | 'game'; chapter: number; diff: Difficulty;
  players: LobbyPlayer[]; maxChapter: number; pvp: boolean }   // + pvp

// C2S 'lobby' 消息新增一个可选字段(房主才能改)
| { t: 'lobby'; hero?: HeroId; chapter?: number; diff?: Difficulty; ready?: boolean; pvp?: boolean }

// NetEv 新增两种事件(复用现有 NetEv 管道,不新增协议通道)
| { k: 'pvpKill'; killer: string; victim: string }   // killer/victim 是 'p0'~'p3'(复用 heroes/control 里已有的 key 规则)
| { k: 'pvpEnd'; scores: { slot: number; kills: number; deaths: number }[] }
```

### 3.2 服务器 `server/net-server.ts`

- `Room` 接口加一个字段:`pvp: boolean`(创建房间时默认 `false`)。
- `'lobby'` 消息处理里,房主在大厅状态下可以切换:
  ```ts
  if (m.pvp !== undefined && c.host && room.state === 'lobby') room.pvp = !!m.pvp;
  ```
- `'start'` 消息处理:
  ```ts
  case 'start':
    if (!c.host || room.state !== 'lobby') return;
    if (room.pvp) { startPvpRoom(); return; }
    // ...原有战役校验与 startGame() 不变
  ```
- 新增 `startPvpRoom()` / `endPvpRoom(reason)`,**不调用** `startChapter()`/`campaignApi`,
  也**不设置** `campaign.active = true`(这样 `hooks.actorDown` 的现有战役实现会自动跳过
  PVP 房间,见 3.3):
  ```ts
  function startPvpRoom() {
    const r = room!; r.gid++;
    clearRemotes();
    loadMap('arena');                       // 复用 game/maploader.ts,已注册好
    resetWeapons(); resetVm(); resetEnemies(); resetOrbs(); resetTurret(); resetPickups(); resetMovers();
    stopSpawns();                           // 保险:确认没有刷怪(game/spawner.ts 已有这个函数)
    const clients = clientsOf(r);
    clients.forEach((c, i) => {
      const spawn = ARENA_SPAWNS[i % ARENA_SPAWNS.length];
      if (c === hostOf(r)) {
        applyHero(c.hero);                  // 只有本机(host)的 player 单例需要这一步,远程玩家的
        resetPlayer(new V3(...spawn.pos), spawn.yaw);   // hp/speed 已经在 RemoteActor 构造时按 hero 设好了
        player.active = true; c.actor = player as unknown as Actor;
      } else {
        const a = new RemoteActor(c.hero, c.slot, c.name); a.place(new V3(...spawn.pos), spawn.yaw);
        addRemote(a); c.actor = a;
      }
    });
    netHooks.drivePlayer = drivePlayer; netHooks.mapEvent = null;
    r.state = 'game'; r.started = Date.now();
    game.mode = 'play';
    hooks.actorDown = pvpActorDown;         // 见 3.3,覆盖战役的实现
    pvpStart(clients.map(c => c.slot));     // src/pvp/mode.ts:初始化比分、重生队列、比赛计时
    r.loading = new Set(clients.filter(c => c.conn).map(c => c.slot)); r.loadUntil = Date.now() + 25000;
    broadcast({ t: 'start', gid: r.gid, chapter: -1, diff: r.diff,   // chapter: -1 作为"这不是战役"的标记,见 3.4
      players: clients.map(c => ({ slot: c.slot, name: c.name, hero: c.hero })), mapEvents: [] });
    broadcastLobby();
  }
  function endPvpRoom(reason: string) {
    const r = room; if (!r || r.state !== 'game') return;
    game.mode = 'menu'; clearRemotes(); player.active = true;
    netHooks.drivePlayer = null; netHooks.mapEvent = null;
    hooks.actorDown = CAMPAIGN_ACTOR_DOWN;  // 还原(保存原函数引用,见 3.3)
    pvpEnd();
    for (const c of clientsOf(r)) { c.actor = null; c.queue.length = 0; }
    r.state = 'lobby'; broadcastLobby();
  }
  ```
- `tick()` 主循环里加一行:`if (room?.pvp && room.state === 'game') updatePvp(DT);`
  (`updatePvp` 来自 `src/pvp/mode.ts`,负责重生倒计时、比赛剩余时间、胜负判定)。

### 3.3 死亡与重生挂钩(`src/pvp/mode.ts`,新文件)

```ts
import { player, game, hooks } from '../game/state';
import type { Actor } from '../game/actors';
import { RemoteActor } from '../heroes/control/remote';
import { ARENA_SPAWNS } from '../world/maps/arena';
import { V3 } from '../core/util';

export const pvpState = {
  active: false,
  scores: new Map<number, { kills: number; deaths: number }>(),
  lastHitBy: new Map<Actor, number>(),      // 受击者 → 最后打他的那个人的 slot(处理击杀归属)
  respawnAt: new Map<Actor, number>(),      // 受击者 → 可以重生的时间戳(performance.now())
  endsAt: 0,
};
const RESPAWN_DELAY = 3500;   // 毫秒,可调

export function pvpStart(slots: number[]) {
  pvpState.active = true; pvpState.scores.clear(); pvpState.lastHitBy.clear(); pvpState.respawnAt.clear();
  for (const s of slots) pvpState.scores.set(s, { kills: 0, deaths: 0 });
  pvpState.endsAt = performance.now() + 8 * 60 * 1000;   // 8 分钟一局,可调;也可以改成"击杀数到 20 先到先赢"
}
export function pvpEnd() { pvpState.active = false; }

/** 覆盖 hooks.actorDown:记分 + 安排重生,不进入战役的倒地/观战流程 */
export function pvpActorDown(a: Actor): boolean {
  if (!pvpState.active) return false;
  const killerSlot = pvpState.lastHitBy.get(a);
  const victimSlot = actorSlot(a);   // 见下面 slotOf 的实现:本机玩家查 clientOf,RemoteActor 读 .slot
  if (victimSlot !== undefined) bump(pvpState.scores, victimSlot, 'deaths');
  if (killerSlot !== undefined && killerSlot !== victimSlot) bump(pvpState.scores, killerSlot, 'kills');
  // 广播击杀事件(复用现有 NetEv 管道,见第 3.1)
  pushPvpKillEvent(killerSlot, victimSlot);
  pvpState.respawnAt.set(a, performance.now() + RESPAWN_DELAY);
  if (a === (player as unknown as Actor)) { player.spectating = true; player.hp = 0; return true; }
  return false;   // RemoteActor:让 hurt() 里既有的 this.spectate() 自动执行(隐藏角色、标记观战)
}

/** 每帧调用:到点的重生 */
export function updatePvp(dt: number) {
  if (!pvpState.active) return;
  const now = performance.now();
  let i = 0;
  for (const [a, at] of pvpState.respawnAt) {
    if (now < at) continue;
    const spawn = ARENA_SPAWNS[i++ % ARENA_SPAWNS.length];
    if (a === (player as unknown as Actor)) { player.spectating = false; /* resetPlayer-equivalent,见 3.2 的 resetPlayer 调用 */ }
    else (a as RemoteActor).place(new V3(...spawn.pos), spawn.yaw);
    pvpState.respawnAt.delete(a);
  }
  if (now > pvpState.endsAt) { /* 调用 endPvpRoom('时间到') ,通过回调或直接 import 都行 */ }
}
```

> 这里 `actorSlot(a)` / `bump` / `pushPvpKillEvent` 是三个几行的小工具函数,照着
> `server/net-server.ts` 里已有的 `clientOf(a)`、`bump(obj,key)`、`pushEv()` 抄一遍写法即可,
> 不是新概念。

### 3.4 客户端 `src/net/client.ts`

现有的 `S2C 'start'` 处理大概率是按 `chapter` 下标去 `CHAPTERS[chapter]` 找地图和开场演出——
需要加一个分支:`if (msg.chapter < 0) { /* PVP:直接 loadMap('arena') + enterPlay(),不跑任何
战役台词/过场逻辑 */ } else { /* 原有战役开局逻辑,不变 */ }`。HUD 上的记分板,最简单的做法是
**不新建 UI 组件**,直接复用已经存在的 `hooks.feed(html)` 文字战报(击杀播报、每隔一段时间播报
一次比分),这是本项目现成、低风险的提示通道,参考 `game/flow.ts` 的 `onEnemyKilled` 怎么调用
`feed()`。

---

## 4. 玩家互相造成伤害:复用现有命中管道,新增一种编码

### 4.1 为什么能"零协议改动"接进现有管道

`weapons/system.ts` 的 `shootRay()` 已经有一套完整的"打中敌人"流程:本机算命中 → 组装
`WireHit`(`[武器下标, 敌人编号nid, 标记位, 部位倍率, 距离, 蓄力, 起点xyz, 命中点xyz]`)→
`netHooks.reportHit` → 客户端塞进下一批 `C2S 'in'` 的 `h` 数组 → 服务器 `processHits()`
按武器射速/起点距离/穿墙校验后结算伤害。

PVP 期间地图上**没有敌人**(`enemies[]` 始终为空,见 arena.ts 的 `waves: []`),所以
"敌人编号 nid"这个字段在 PVP 期间原本就是闲置的——**把 `nid` 取负数,专门用来表示"目标是哪个
玩家的座位号"**,正数 nid 继续表示敌人编号,两者永远不会冲突(敌人 nid 从 1 开始递增,永远是
正数):

```
nid 编码规则:
  nid > 0  → 普通敌人(现有逻辑,不变)
  nid < 0  → PVP 目标,目标座位号 slot = -1 - nid(slot 0 → nid=-1,slot 3 → nid=-4)
```

### 4.2 客户端:新增一次"对其他玩家"的射线检测

新文件 `src/game/pvpraycast.ts`:

```ts
import { V3, type Vec3 } from '../core/util';
import { remotes } from '../heroes/control/remote';
import { targetable } from './actors';

/** 射线与"站立胶囊体"的最近距离(把玩家碰撞体近似成一条竖直线段 + 半径,和 hitsCapsule 的简化方式一致) */
function raySegDist(o: Vec3, d: Vec3, maxT: number, A: Vec3, B: Vec3) {
  // 标准的两线段最近点算法(ray 当作 [0, maxT] 的线段,capsule 的中轴 A→B)
  // ……(Ericson《Real-Time Collision Detection》ClosestPtSegmentSegment 的标准实现,四则运算,无特殊依赖)
}

export function raycastPvpActors(o: Vec3, d: Vec3, maxT: number) {
  let best: { dist: number; slot: number; head: boolean } | null = null;
  for (const a of remotes) {
    if (!targetable(a)) continue;
    const A = new V3(a.pos.x, a.pos.y + 0.35, a.pos.z), B = new V3(a.pos.x, a.pos.y + 1.55, a.pos.z);
    const { dist, t } = raySegDist(o, d, maxT, A, B);
    if (dist <= a.r + 0.05 && (!best || t < best.dist)) best = { dist: t, slot: a.slot, head: /* 最近点的 y 接近 B,见下 */ false };
  }
  return best;
}
```

> 头部判定:`raySegDist` 顺手返回"最近点在线段上的比例 s∈[0,1]",`s > 0.8` 近似当作爆头
> (对应大约 y > pos.y+1.27,比 `chestOf` 的 1.15 更高,偏向头颈部位)。这是近似判定,不是精确
> 的头部碰撞球,和项目里敌人之外很多判定本身的"够用就行"风格一致,后续可以细化。

### 4.3 接入 `weapons/system.ts`

只在 `shootRay()` 里加一个**自成一段、默认直接跳过**的代码块,不改动任何既有分支结构:

```ts
// 现有:const wr = rayWorld(o, d, 150); const rk = rayRockets(...); raycastEnemies(...);
// 新增(紧跟在 raycastEnemies 调用之后,enemy 的 for 循环之前):
if (pvpState.active) {                         // 单机/合作时恒为 false,这段是纯空操作
  const ph = raycastPvpActors(o, d, Math.min(res.end, wr.t));
  if (ph) {
    reportPvpHit(def, ph, o, d, ph.dist);        // 新增的小函数:组装 WireHit(nid = -1-ph.slot)并调用 netHooks.reportHit
    res.hit = true; res.end = ph.dist;
    if (!pierce) return res;
  }
}
// 现有:for (const h of hits) { ... }  —— PVP 期间 hits 始终为空,这段天然不执行,不用改
```

这样改动的"爆炸半径"被严格限制在:**只有 `pvpState.active === true` 时才会执行新代码**,
单人战役、4 人合作联机(`pvpState.active` 恒为 `false`)的行为**逐字节不变**。

### 4.4 服务器:`processHits()` 加一个分支

```ts
// 现有:const [wi, nid, fl, mulIn, dist, ch, ox, oy, oz, px, py, pz] = h;
// 现有的武器校验、射速校验、起点距离校验、穿墙校验都直接复用,改动只在"找目标"这一步之后:
if (nid < 0) {
  if (!room.pvp) { rej('不在PVP房间'); continue; }
  const slot = -1 - nid;
  const tc = clientsOf(room).find(x => x.slot === slot);
  const target = tc?.actor;
  if (!target || tc === c || !target.active || target.downed || target.spectating || target.hp <= 0) { rej('目标不对'); continue; }
  if (!hitsCapsule(target, p, 0.6)) { rej('没打在目标身上'); continue; }   // game/actors.ts 现成的函数
  const head = !!(fl & 1);
  const dmg = (base计算同现有逐行逻辑) * (head ? def.headMul : 1);
  pvpState.lastHitBy.set(target, c.slot);     // 记住是谁打的,actorDown 时用来算击杀归属
  const hp0 = target.hp; target.hurt(dmg, p); c.st.dmg += Math.max(0, hp0 - Math.max(0, target.hp));
  c.st.hitsOk++; continue;
}
// 现有:const e = enemies.find(x => x.nid === nid); ……不变
```

---

## 5. 英雄与武器在 PVP 里怎么处理

- **技能全部保留**:冲刺、盾冲/能量屏障、钩索、EMP 手雷、治疗信标、纳米护甲、推进背包都是
  "本机预测 + 服务器校验"的通用机制(`heroes/abilities.ts`),天然适用于 PVP,不需要改。
- **终极技能**:白鹭的"复苏"、渡鸦的"解析"效果只对"队友/敌人机兵"生效,在没有机兵和队友概念的
  PVP 里需要重新解释(比如"解析"可以改成"标记并弱点增伤全体敌对玩家")——建议第一版 PVP
  **先允许 4 个人用同一个英雄池但不限定分组**,终极技能效果按"队友=自己之外都是敌人"重新映射,
  这是数值/文案层面的小改动,不涉及新的工程机制。
- **铁砧的"穹顶"/"能量屏障"**:挡"一切投射物"这件事本身是通用的(`enemies/common.ts` 的
  `hitBarrier`),子弹/技能投射物已经会被挡,不用特殊处理。
- **轨道炮台**(火花终极技能):目前只会索敌 `enemies[]`,PVP 期间敌人列表为空,召唤出来会没有
  目标——第一版建议召唤时提示"无目标"或暂时禁用这个终极技能在 PVP 里的使用,作为已知限制写进
  上线说明,后续可以把 `ultimate/turret.ts` 的 `pickEnemy()` 扩展成也能索敌其他玩家。

---

## 6. 玩法与分期建议

1. **M-PVP-a(最小可玩)**:4 人自由混战(FFA),上面第 3~4 节的全部内容,8 分钟或 20 杀封顶,
   死亡 3.5 秒后随机一个出生点复活,结束后显示 K/D 排名。
2. **M-PVP-b**:2v2 小队(出生点按队伍分两组,互相不计入自己队友的"杀"数,UI 区分队伍颜色——
   `heroes/defs.ts` 的 `SLOT_COLORS` 已经有现成的分槏位配色,可以直接按队伍复用两套配色)。
3. **M-PVP-c**:记分板 HUD(不再复用文字播报,做一个真正的计分面板)、终极技能的 PVP 专属改写、
   轨道炮台索敌玩家。

**验证方式建议**(参照本项目一直在用的自动测试方式):`tools/nettest.mjs` 已经有"起服务器 + N
个无头浏览器机器人"的框架,新增一个 `--pvp` 参数让机器人互相开火,检验命中、重生、计分是否符合
预期——这应该是落地这份方案时的第一步,而不是最后一步。

---

## 7. 文件改动清单(落地时对照这份清单逐项做)

| 文件 | 改动类型 | 说明 |
|---|---|---|
| `src/world/maps/arena.ts` | ✅ 已完成 | PVP 地图,导出 `ARENA_SPAWNS` |
| `src/world/maps/index.ts` | ✅ 已完成 | 注册 `arena` 地图 |
| `src/pvp/mode.ts` | 待新建 | 比分、重生、`pvpActorDown`、`updatePvp` |
| `src/game/pvpraycast.ts` | 待新建 | 客户端对其他玩家的射线检测 |
| `src/net/proto.ts` | 待新增字段 | `LobbyInfo.pvp`、`C2S 'lobby'.pvp`、`NetEv` 两个新变体 |
| `src/weapons/system.ts` | 待新增代码块 | `shootRay()` 里加一段 `if (pvpState.active)`,见 4.3 |
| `server/net-server.ts` | 待新增函数 + 分支 | `Room.pvp`、`startPvpRoom`/`endPvpRoom`、`processHits` 加分支、`tick()` 加一行 |
| `src/net/client.ts` | 待新增分支 | `'start'` 消息按 `chapter < 0` 走 PVP 开局路径 |
| `src/ui/menu.ts` | 待新增 UI | 联机大厅加一个"PVP"切换开关(房主可见) |
| `tools/nettest.mjs` | 待新增参数 | `--pvp` 模式的自动化验证 |
