// 地图注册表（选图菜单从这里读取）
import type { MapInfo } from '../mapdef';
import { buildPlaza } from './plaza';
import { buildHarbor } from './harbor';
import { buildArctic } from './arctic';
import { buildOutpost } from './outpost';
import { buildSkyway } from './canyon';
import { buildSkywayBC } from './cooling';
import { buildSkywayCD } from './skyport';
import { buildSkyline } from './skyline';
import { buildZenith } from './zenith';
import { buildArena } from './arena';

export const MAPS: MapInfo[] = [
  { id: 'plaza', name: '中央广场', desc: '地中海小镇广场，紧凑的近距离交火', size: '56 × 56 m', time: '正午 · 单波 19 敌', build: buildPlaza },
  { id: 'harbor', name: '落日港口', desc: '集装箱码头：岸桥吊机、货轮与仓库，可登上集装箱顶部', size: '156 × 96 m', time: '黄昏 · 4 波 50 敌', build: buildHarbor },
  { id: 'arctic', name: '北境研究站', desc: '雪原科考基地：拱顶机库、穹顶实验舱、雷达塔，极光与降雪', size: '140 × 140 m', time: '夜色 · 4 波 52 敌', build: buildArctic },
  { id: 'outpost', name: '山谷前哨', desc: '天穹升降站 A 区：被占领的山间小镇与赫利俄斯检查站，可登上粮仓屋顶与瞭望塔', size: '112 × 160 m', time: '清晨 · 4 波 47 敌', build: buildOutpost },
  { id: 'skyway', name: '天穹 A–B 区', desc: '山谷前哨（闸门已打开）+ B 区峡谷公路：30m 岩壁、废弃车队、塌方落石、崖壁观察哨、铁路桥头', size: '112 × 330 m', time: '清晨 · 5 波 67 敌', build: buildSkyway },
  { id: 'skywayBC', name: '天穹 B–C 区', desc: '峡谷公路 + 铁路桥（上层铁轨 / 下层检修通道）+ C 区反应堆冷却区：可以走进两座停运的冷却塔，管廊顶上有检修走道', size: '112 × 390 m', time: '清晨 · 5 波 67 敌', build: buildSkywayBC },
  { id: 'skywayCD', name: '天穹 C–D 区', desc: '反应堆冷却区 + D 区升降站基座：三层环形平台围着缆绳锚固核心，两座吊塔、电容阵列、维修机库', size: '262 × 130 m', time: '清晨 · 5 波 68 敌', build: buildSkywayCD },
  { id: 'skyline', name: '天穹升降站 · 全线', desc: 'A–D 四个区连成一张地图（分区流式加载）：从山谷前哨一路打到缆绳脚下的升降站基座', size: '262 × 550 m', time: '清晨 · 6 波 91 敌', build: buildSkyline },
  { id: 'zenith', name: '零点平台', desc: '天穹升降站顶层：悬在云海上方 2200m 的圆形平台，缆绳从中间穿过（第 5 章最终 Boss 场地）', size: '直径 60 m', time: '黄昏 · 3 波 30 敌', build: buildZenith },
  { id: 'arena', name: '零点竞技场 · PVP', desc: 'PVP 对战专用地图：中心高台 + 四象限掩体群，四个出生点呈 90° 对称，远/中/近三种交战距离都有节奏', size: '直径 70 m', time: '黄昏 · 4 人对战', build: buildArena },
];
