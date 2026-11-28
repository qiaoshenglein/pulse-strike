// 主菜单（v9.9）：首页四个大按钮（战役 / 遭遇战 / 联机 / 设置）→ 各自的子页面
//   战役：章节（一行小卡片 + 选中章节的说明）、难度、英雄、开始
//   遭遇战：地图、英雄、开始
//   联机：net/ui.ts 生成的房间 / 大厅界面
//   设置：画质、配乐、操作说明
// Esc / 返回按钮回到首页。英雄选择只有一份（#heroBlock），显示战役 / 遭遇战页时搬过去
import { $ } from '../core/util';
import { IS_TOUCH, type QualityName } from '../core/env';
import { applyQuality } from '../core/render';
import { music } from '../core/music';
import { game } from '../game/state';
import { selected, selectMap, startGame, menuApi, HERO_KEY } from '../game/flow';
import { campaign, DIFF, saveProgress, type Difficulty } from '../campaign/state';
import { CHAPTERS, UPCOMING } from '../campaign/chapters';
import { MAPS } from '../world/maps';
import { HEROES, HERO_IDS, heroesForChapter, type HeroId } from '../heroes/defs';
import { weaponDef } from '../weapons/defs';

export type Screen = 'home' | 'campaign' | 'skirmish' | 'net' | 'settings';
const IDS: Record<Screen, string> = { home: 'scrHome', campaign: 'scrCampaign', skirmish: 'scrSkirmish', net: 'scrNet', settings: 'scrSettings' };
export const menu = { screen: 'home' as Screen, onShow: {} as Partial<Record<Screen, () => void>>, onHide: {} as Partial<Record<Screen, () => void>> };
const esc = (s: string) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** 切换子页面 */
export function showScreen(s: Screen) {
  const prev = menu.screen;
  if (prev !== s) menu.onHide[prev]?.();
  menu.screen = s;
  for (const k in IDS) $(IDS[k as Screen]).classList.toggle('on', k === s);
  if (s === 'campaign' || s === 'skirmish') {
    selected.mode = s;
    $(IDS[s]).querySelector('.heroSlot')!.appendChild($('heroBlock'));
    // 菜单背景换成这一章 / 这张地图
    selectMap(s === 'campaign' ? CHAPTERS[selected.chapter].map : selected.id);
  }
  render();
  menu.onShow[s]?.();
  // 让第一个按钮可以直接按回车（键盘 / 手柄用户）
  const first = $(IDS[s]).querySelector<HTMLElement>(s === 'home' ? '.hb' : '[data-start], .back');
  if (first && !IS_TOUCH) first.focus({ preventScroll: true });
}

// ---------- 首页 ----------
function renderHome() {
  const n = Math.min(campaign.unlocked, CHAPTERS.length), ch = CHAPTERS[n - 1];
  $('hbCamp').textContent = n <= 1 ? `从${CHAPTERS[0].sub}《${CHAPTERS[0].title}》开始` : `继续 · ${ch.sub}《${ch.title}》`;
}
// ---------- 战役 ----------
function renderChapters() {
  $('chapSel').innerHTML = CHAPTERS.map((c, i) => {
    const locked = i >= campaign.unlocked;
    return `<button class="chip${i === selected.chapter ? ' on' : ''}${locked ? ' locked' : ''}" data-ch="${i}" title="${locked ? '完成上一章后解锁' : esc(c.brief)}"><i>${i + 1}</i><b>${esc(c.title)}</b></button>`;
  }).join('') + UPCOMING.map(u => `<button class="chip locked" disabled title="${esc(u.brief)}"><i>${esc(u.tag)}</i><b>${esc(u.title)}</b></button>`).join('');
  const c = CHAPTERS[selected.chapter];
  $('chapInfo').innerHTML = `<em>${esc(c.sub)} · 约 ${esc(c.time)}</em><b>${esc(c.title)}</b><span>${esc(c.brief)}</span>`;
  $('diffSel').innerHTML = (Object.keys(DIFF) as Difficulty[]).map(d => `<button data-d="${d}" class="${d === campaign.difficulty ? 'on' : ''}">${DIFF[d].label}</button>`).join('');
}
// ---------- 遭遇战 ----------
function renderMaps() {
  $('mapSel').innerHTML = MAPS.map(m => `<button class="chip${m.id === selected.id ? ' on' : ''}" data-map="${m.id}"><b>${esc(m.name)}</b></button>`).join('');
  const m = MAPS.find(x => x.id === selected.id) || MAPS[0];
  $('mapInfo').innerHTML = `<em>${esc(m.size)} · ${esc(m.time)}</em><b>${esc(m.name)}</b><span>${esc(m.desc)}</span>`;
}
// ---------- 英雄 ----------
function renderHeroes() {
  const avail = selected.mode === 'skirmish' ? HERO_IDS : heroesForChapter(selected.chapter);
  $('heroSel').innerHTML = HERO_IDS.map(id => {
    const h = HEROES[id], ok = avail.includes(id);
    return `<button data-h="${id}" class="${id === selected.hero && ok ? 'on' : ''}${ok ? '' : ' lock'}" title="${ok ? h.role : '战役第 ' + (h.firstChapter + 1) + ' 章登场后可选'}">${h.name}</button>`;
  }).join('');
  const cur = avail.includes(selected.hero) ? selected.hero : 'spark', h = HEROES[cur];
  const key = (k: string, t: string) => IS_TOUCH ? t : k;
  const ab = (k: string, a: { name: string; desc: string }) => `<span class="ab" title="${esc(a.desc)}"><em>${k}</em>${esc(a.name)}</span>`;
  const info = $('heroInfo'); info.style.setProperty('--hc', h.color);
  info.innerHTML = `<b>${h.name}</b> · ${h.role} · 生命 ${h.hp}${h.dmgTaken < 1 ? `（受伤 −${Math.round((1 - h.dmgTaken) * 100)}%）` : ''} · ${h.weapons.map(w => weaponDef(w).short).join(' / ')}<br>`
    + ab(key('Shift', '机动'), h.mobility) + ab(key('F', '战术'), h.tactical) + ab(key('Q', '终极'), h.ult) + ab('被动', h.passive)
    + (selected.mode === 'campaign' && cur !== selected.hero ? '<br><span style="opacity:.7">所选英雄在这一章还没登场，本章用火花</span>' : '');
}
// ---------- 设置 ----------
function renderSettings() {
  document.querySelectorAll<HTMLElement>('#musicSel button').forEach(b => b.classList.toggle('on', (b.dataset.m === '1') === music.on));
}

export function render() {
  renderHome();
  if (menu.screen === 'campaign') { renderChapters(); renderHeroes(); }
  if (menu.screen === 'skirmish') { renderMaps(); renderHeroes(); }
  if (menu.screen === 'settings') renderSettings();
}

export function initMenu() {
  menuApi.render = render;
  menuApi.show = (s) => showScreen(s as Screen);
  if (IS_TOUCH) { $('keysDesk').style.display = 'none'; $('keysTouch').style.display = 'block'; }
  const root = $('menu');
  // 所有点击都在这里分发（子页面的内容是 innerHTML 生成的，不单独绑定）
  root.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!t) return;
    const d = t.dataset;
    if (d.go) { e.stopPropagation(); showScreen(d.go as Screen); return; }
    if ('back' in d) { e.stopPropagation(); showScreen('home'); return; }
    if (d.start) { e.stopPropagation(); selected.mode = d.start as 'campaign' | 'skirmish'; startGame(); return; }
    if (d.ch !== undefined) {
      e.stopPropagation(); const i = Number(d.ch); if (i >= campaign.unlocked) return;
      selected.chapter = i; render(); selectMap(CHAPTERS[i].map); return;
    }
    if (d.map) { e.stopPropagation(); selected.id = d.map; selectMap(d.map); render(); return; }
    if (d.d) { e.stopPropagation(); campaign.difficulty = d.d as Difficulty; saveProgress(); render(); return; }
    if (d.h) {
      e.stopPropagation(); if (t.classList.contains('lock')) return;
      selected.hero = d.h as HeroId; try { localStorage.setItem(HERO_KEY, d.h); } catch { /* 忽略 */ }
      render(); return;
    }
    if (d.m) { e.stopPropagation(); music.on = d.m === '1'; try { localStorage.setItem('pulse-strike-music', music.on ? '1' : '0'); } catch { /* 忽略 */ } render(); return; }
  });
  // 画质按钮在设置页和暂停菜单里都有
  document.querySelectorAll<HTMLElement>('[data-q]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); applyQuality(b.dataset.q as QualityName); }));
  // Esc：子页面回到首页（只在主菜单里；游戏中的 Esc 是暂停）
  addEventListener('keydown', (e) => {
    if (game.mode !== 'menu' || !root.classList.contains('on') || document.getElementById('acctDlg')?.classList.contains('on')) return;
    if ((e.code === 'Escape' || e.code === 'Backspace') && menu.screen !== 'home' && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); showScreen('home'); }
  });
  showScreen('home');
}
