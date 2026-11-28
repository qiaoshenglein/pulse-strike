// 英雄数据：生命 / 移速 / 受伤倍率 / 武器 / 三个技能（Shift 机动、F 战术、Q 终极）/ 被动
// 和 weapons/defs.ts 一样：改数值只改这里，不动逻辑。技能逻辑在 heroes/abilities.ts，外观在 models.json 的 hero_* 套件
// 同一份定义有三种控制方式：本机玩家（abilities.ts）、AI 队友（allies/mates.ts）、远端玩家（control/remote.ts，M5 联网时接入）
export type HeroId = 'spark' | 'anvil' | 'raven' | 'egret';

export interface HeroDef {
  id: HeroId; name: string; role: string;
  color: string;           // 界面颜色（名牌、小队面板）
  hp: number; speed: number;
  dmgTaken: number;        // 受到伤害的倍率（铁砧 0.8 = 减伤 20%）
  aggro: number;           // 敌人选目标时的距离倍率（< 1 = 更容易被当作目标）
  weapons: string[];       // 武器 id（weapons/defs.ts），顺序 = 1~4 键
  kit: string;             // models.json 里的外观套件
  firstChapter: number;    // 战役里从第几章（下标，0 = 第一章）开始可以选；剧情里还没登场的英雄不能选
  mobility: { name: string; cd: number; desc: string; [k: string]: any };
  tactical: { name: string; cd: number; desc: string; hold?: boolean; [k: string]: any };
  ult: { name: string; cost: number; desc: string; [k: string]: any };
  passive: { name: string; desc: string; [k: string]: any };
  /** 体型差异化(纯外观,不影响碰撞体积/IK 抓握点):size=整体缩放;chestY/chestZ=胸腔纵深;
   *  hipX/hipZ=骨盆宽/厚;armX/armZ、legX/legZ=四肢粗细;head=头部缩放。默认 1(无差异)。
   *  见 heroes/avatar.ts 的应用方式与 tools/body_preview.py 的离线渲染验证 */
  build?: { size?: number; chestY?: number; chestZ?: number; hipX?: number; hipZ?: number; armX?: number; armZ?: number; legX?: number; legZ?: number; head?: number };
}

export const HEROES: Record<HeroId, HeroDef> = {
  spark: {
    id: 'spark', name: '火花', role: '突击', color: '#f2c230',
    hp: 200, speed: 5.5, dmgTaken: 1, aggro: 1,
    weapons: ['rifle', 'pistol', 'shotgun', 'railgun'], kit: 'hero_spark', firstChapter: 0,
    // 均衡体型:主角基准身材,运动员级精瘦,作为其他英雄的对照基准
    build: { size: 1.0, chestY: 1.0, chestZ: 1.0, hipX: 1.0, hipZ: 1.0, armX: 0.96, armZ: 0.96, legX: 0.97, legZ: 0.97, head: 1.0 },
    mobility: { name: '脉冲冲刺', cd: 7, desc: '向移动方向冲刺 6 米', dist: 6, dur: 0.18 },
    tactical: { name: 'EMP 手雷', cd: 14, desc: '5 米内的机兵瘫痪 2.5 秒，盾兵护盾关闭 4 秒', radius: 5, stun: 2.5, shieldOff: 4, dmg: 20, fuse: 1.1, speed: 17 },
    ult: { name: '轨道炮台', cost: 1600, desc: '呼叫轨道炮台浮空 12 秒自动索敌' },
    passive: { name: '老熟人', desc: '打机兵弱点（核心 / 背部 / 关节）伤害 +15%', weakMul: 1.15 },
  },
  anvil: {
    id: 'anvil', name: '铁砧', role: '重装', color: '#5aa0ff',
    hp: 320, speed: 4.8, dmgTaken: 0.8, aggro: 0.8,
    weapons: ['minigun', 'pistol'], kit: 'hero_anvil', firstChapter: 0,
    // 重装块头:全队最高最壮,宽肩厚胸,四肢粗壮如装甲柱,头盔也更厚重——远处靠轮廓就能认出是他
    build: { size: 1.13, chestY: 1.04, chestZ: 1.28, hipX: 1.22, hipZ: 1.18, armX: 1.4, armZ: 1.34, legX: 1.28, legZ: 1.24, head: 1.08 },
    mobility: { name: '盾冲', cd: 10, desc: '向前冲撞 8 米，撞开敌人并造成 60 伤害', dist: 8, dur: 0.45, dmg: 60, radius: 1.7 },
    tactical: { name: '能量屏障', cd: 0, hold: true, desc: '按住 F 举起屏障（能量 800，打空后 6 秒恢复）', energy: 800, regen: 160, delay: 1.5, broken: 6 },
    ult: { name: '穹顶', cost: 1600, desc: '7 米球形护罩 8 秒，挡住一切投射物（包括 Boss 全屏充能）', radius: 7, dur: 8 },
    passive: { name: '磐石', desc: '敌人优先攻击铁砧；扶起队友的速度 ×1.5；受到伤害 -20%', revive: 1.5 },
  },
  raven: {
    id: 'raven', name: '渡鸦', role: '狙击 / 侦察', color: '#4ee6c8',
    hp: 170, speed: 5.5, dmgTaken: 1, aggro: 1,
    weapons: ['railgun', 'crow'], kit: 'hero_raven', firstChapter: 2,
    // 高瘦侦察兵体型:整体偏高,胸腔收窄、骨盆收窄,四肢修长纤细——轮廓一眼区别于铁砧的厚重
    build: { size: 1.07, chestY: 0.98, chestZ: 0.86, hipX: 0.86, hipZ: 0.84, armX: 0.82, armZ: 0.8, legX: 0.83, legZ: 0.8, head: 0.95 },
    mobility: { name: '钩索', cd: 9, desc: '射向 30 米内的墙面 / 顶棚并把自己拉过去', range: 30, speed: 24 },
    tactical: { name: '治疗信标', cd: 20, desc: '脚下放置治疗信标 6 秒，圈内每秒回复 32', dur: 6, heal: 32 },
    ult: { name: '解析', cost: 1600, desc: '标记 50 米内全部敌人 10 秒（穿墙可见），全队打弱点 ×1.5', radius: 50, dur: 10, weakMul: 1.5 },
    passive: { name: '鹰眼', desc: '每 10 秒自动标记视野内的敌人', every: 10 },
  },
  // 白鹭只在真人选她时出现：战役里不做 AI 白鹭，也不加进剧情队友（台词不用改）
  egret: {
    id: 'egret', name: '白鹭', role: '医疗', color: '#7fe0a8',
    hp: 180, speed: 5.6, dmgTaken: 1, aggro: 1,
    weapons: ['tether', 'needler'], kit: 'hero_egret', firstChapter: 0,
    // 小巧医疗兵体型:整体偏矮小,四肢纤细,头部比例略大——亲和、灵巧,和三名战斗英雄的厚重感拉开差距
    build: { size: 0.9, chestY: 0.97, chestZ: 0.9, hipX: 0.92, hipZ: 0.89, armX: 0.8, armZ: 0.78, legX: 0.87, legZ: 0.84, head: 1.07 },
    mobility: { name: '推进背包', cd: 8, desc: '向上推进 4 米后缓降，空中可以控制方向', rise: 4, riseT: 0.42, glide: 2.4, drift: 5.2 },
    tactical: { name: '纳米无人机', cd: 16, desc: '给准星指着的队友（没有就给自己）附着 6 秒，+150 临时护甲', armor: 150, dur: 6, range: 30 },
    ult: { name: '复苏', cost: 1600, desc: '15 米内所有倒地的队友立即站起，范围内全员回满生命', radius: 15 },
    passive: { name: '生命纽带', desc: '光束连着倒地的队友时，2 秒就能把他扶起（不用走到身边）', time: 2 },
  },
};
export const HERO_IDS = Object.keys(HEROES) as HeroId[];
/** 战役第 chapter 章（下标）可以选哪些英雄 */
export const heroesForChapter = (chapter: number) => HERO_IDS.filter(id => HEROES[id].firstChapter <= chapter);
/** 每个玩家位的个人强调色（肩甲 / 头盔侧条）；友方任何部件都不用红色 */
export const SLOT_COLORS = ['#4cc9ff', '#8dff6a', '#ffd84a', '#c48dff'];
