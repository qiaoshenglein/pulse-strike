// 重装猎兵:守卫机兵的强化型变种。复用守卫的全部 AI/动画逻辑(guard.ts),只换数值和外观——
// 更高生命、更大体型、更慢移速、开火更猛,逼玩家优先处理或拉开距离,和普通守卫形成明显的"硬度"差异。
import { GUARD } from './guard';
import type { EnemyType } from './enemy';

export const BRUTE: EnemyType = {
  ...GUARD,
  id: 'brute', name: '重装猎兵',
  hp: 480, scale: 1.32, speedMul: 0.74, fireMul: 0.82, dmgMul: 1.4,
  colors: { paint: 0x4a3230, accent: 0xffb020, dark: 0x1f2024, metal: 0x8a8378 },
  glow: 0xff9a2a, visor: 0xffae2a, outline: 0xff7a1a,
};
