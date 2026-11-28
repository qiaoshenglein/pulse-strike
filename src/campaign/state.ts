// 战役全局状态（单独成模块，避免循环引用）
import { V3 } from '../core/util';

export type Difficulty = 'easy' | 'normal' | 'hard';
export const DIFF: Record<Difficulty, { label: string; dmg: number; boss: number; revives: number; count: number }> = {
  easy:   { label: '简单', dmg: 0.6,  boss: 0.75, revives: 3, count: 0.8 },
  normal: { label: '普通', dmg: 1.0,  boss: 1.0,  revives: 2, count: 1.0 },
  hard:   { label: '困难', dmg: 1.35, boss: 1.3,  revives: 0, count: 1.25 },
};
export const campaign = {
  active: false, chapter: 0, difficulty: 'normal' as Difficulty,
  revives: 0, deaths: 0, t0: 0,
  cp: { step: 0, pos: new V3(), yaw: 0 },
  unlocked: 1,           // 已解锁的章节数
};
/** 由 runner 注入（flow 通过它启动/重试/退出战役，避免循环引用） */
export const campaignApi = { start: (_n: number) => {}, retry: () => {}, next: () => {}, leave: () => {}, fail: () => {} };
const KEY = 'pulse-strike-campaign';
export function loadProgress() {
  try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); if (s.unlocked) campaign.unlocked = s.unlocked; if (s.difficulty) campaign.difficulty = s.difficulty; } catch { /* 沙盒或隐私模式 */ }
}
export function saveProgress() {
  try { localStorage.setItem(KEY, JSON.stringify({ unlocked: campaign.unlocked, difficulty: campaign.difficulty })); } catch { /* 忽略 */ }
  progressHooks.saved?.();
}
/**
 * 账号（v9.9）：进度保存后同步到服务器（net/account.ts 设置）；单机打通一章后上报战绩。
 * 服务器上（联网房间进程）不设置，战绩由房间进程直接报给网关
 */
export const progressHooks = {
  saved: null as null | (() => void),
  chapterWon: null as null | ((r: { chapter: number; secs: number; kills: number; difficulty: Difficulty }) => void),
};
