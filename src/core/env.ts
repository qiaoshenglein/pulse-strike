// 运行环境：设备类型识别与画质档位
export const IS_TOUCH = matchMedia('(pointer:coarse)').matches && navigator.maxTouchPoints > 0;

export type QualityName = 'low' | 'mid' | 'high';
export interface QualityDef { pr: number; prMax: number; shadow: number; msaa: number; bloom: boolean; label: string }
export const QUALITY: Record<QualityName, QualityDef> = {
  low:  { pr: 0.75, prMax: 1.0, shadow: 1024, msaa: 0, bloom: false, label: '低' },
  mid:  { pr: 1.0,  prMax: 1.5, shadow: 1024, msaa: 2, bloom: true,  label: '中' },
  high: { pr: 1.5,  prMax: 2.0, shadow: 2048, msaa: 4, bloom: true,  label: '高' },
};
export const settings = { quality: (IS_TOUCH ? 'mid' : 'high') as QualityName };
