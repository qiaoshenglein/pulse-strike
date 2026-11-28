// 地图注册表（选图菜单从这里读取）
import type { MapInfo } from '../mapdef';
import { buildPlaza } from './plaza';
import { buildHarbor } from './harbor';
import { buildArctic } from './arctic';

export const MAPS: MapInfo[] = [
  { id: 'plaza', name: '中央广场', desc: '地中海小镇广场，紧凑的近距离交火', size: '56 × 56 m', time: '正午 · 单波 14 敌', build: buildPlaza },
  { id: 'harbor', name: '落日港口', desc: '集装箱码头：岸桥吊机、货轮与仓库，可登上集装箱顶部', size: '156 × 96 m', time: '黄昏 · 4 波 32 敌', build: buildHarbor },
  { id: 'arctic', name: '北境研究站', desc: '雪原科考基地：拱顶机库、穹顶实验舱、雷达塔，极光与降雪', size: '140 × 140 m', time: '夜色 · 4 波 34 敌', build: buildArctic },
];
