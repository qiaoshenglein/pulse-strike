// 蜂群尖兵:爆破蜂的弱化/快速型变种。复用爆破蜂的全部 AI 逻辑(crawler.ts),体型更小、移速更快、
// 单体更弱但更容易成群出现——和原版爆破蜂形成"数量换质量"的差异,逼玩家用范围武器而不是逐个点杀。
import { CRAWLER } from './crawler';
import type { EnemyType } from './enemy';

export const SWARM: EnemyType = {
  ...CRAWLER,
  id: 'swarm', name: '蜂群尖兵',
  hp: 24, scale: 0.6, speedMul: 1.32, dmgMul: 0.55,
  colors: { paint: 0xd8e2c0, accent: 0x9adf3a, dark: 0x262a1f, metal: 0x9aa89a },
  glow: 0xaaff3a, visor: 0xc8ff5a, outline: 0x7acc20,
};
