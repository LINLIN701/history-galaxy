/**
 * app.js — 状态、交互、UI
 */

import {
  yearToU, uToYear, spanInDays, solveSpan, snapSpan, U_MIN, NOW,
  fmtYear, fmtWhen, fmtPrecise, evRange, plotYear,
} from './time.js?v=29';
import { loadAll, findEvent, jitter, CATEGORIES, REGIONS, regionMeta, catLabel } from './data.js?v=29';
import { CanvasView } from './canvas.js?v=29';
import { loadPeople, personRecord, leaderboard, PRICING, ROLE_LABEL } from './people.js?v=29';
import { store } from './store.js?v=29';
import { auth } from './auth.js?v=29';
import { drafts, prepareImages, toIssueText, MAX_IMAGES } from './drafts.js?v=29';
import { observer, normalizeCode, formatCode } from './observer.js?v=29';

const $ = (id) => document.getElementById(id);

/* 贡献入口的落点。站内写、存本机；要进公共库才走 Git。
   入口是 issue 选择页而不是单模板 URL：模板改名不会让链接失效。 */
const REPO = 'https://github.com/LINLIN701/history-galaxy';
const NEW_ISSUE = `${REPO}/issues/new/choose`;

/**
 * 时间尺度档位。点击后把视图动画到该跨度，中心不动。
 * 「全史」不是某个天数，而是 us=1（整条轴），所以单独标出来。
 */
const UNITS = [
  { key: 'all', label: '全史', days: null },
  { key: 'kyr', label: '千年', days: 365250 },
  { key: 'cent', label: '百年', days: 36525 },
  { key: 'dec', label: '十年', days: 3650 },
  { key: 'yr', label: '年', days: 365 },
  { key: 'mo', label: '月', days: 30 },
  { key: 'day', label: '日', days: 1 },
];

const el = {
  canvas: $('sky'),
  search: $('search'),
  results: $('search-results'),
  statCount: $('stat-count'),
  statSpan: $('stat-span'),
  drawer: $('drawer'),
  drawerBody: $('drawer-body'),
  drawerClose: $('drawer-close'),
  pills: $('pills'),
  daily: $('daily'),
  dailyTitle: $('daily-title'),
  dailyTime: $('daily-time'),
  dailySummary: $('daily-summary'),
  dailyClaims: $('daily-claims'),
  dailyPrev: $('daily-prev'),
  dailyNext: $('daily-next'),
  dailyClose: $('daily-close'),
  loading: $('loading'),
  error: $('error'),
  hint: $('hint'),
  side: $('side'),
  sideList: $('side-list'),
  sideCount: $('side-count'),
  demoNote: $('demo-note'),
  sideToggle: $('side-toggle'),
  sideOpen: $('side-open'),
  scanReadout: $('scan-readout'),
  scanYear: $('scan-year'),
  panel: $('panel'),
  panelBody: $('panel-body'),
  panelClose: $('panel-close'),
  navMe: $('nav-me'),
  navCrew: $('nav-crew'),
  navAccount: $('nav-account'),
  accountAva: $('account-ava'),
  accountIco: $('account-ico'),
  accountLabel: $('account-label'),
  gate: $('gate'),
  gateClose: $('gate-close'),
  gateLogin: $('gate-login'),
  gateSkip: $('gate-skip'),
  units: $('units'),
  fab: $('fab'),
  compose: $('compose'),
  composeClose: $('compose-close'),
  composeTabs: $('compose-tabs'),
  cTitle: $('c-title'),
  cYear: $('c-year'),
  cEra: $('c-era'),
  cCats: $('c-cats'),
  cRegion: $('c-region'),
  cTarget: $('c-target'),
  cNote: $('c-note'),
  cUrl: $('c-url'),
  cName: $('c-name'),
  cImg: $('c-img'),
  cImgAdd: $('c-img-add'),
  cThumbs: $('c-thumbs'),
  cSave: $('c-save'),
  cClose2: $('c-close2'),
  cData: $('c-data'),
  cStatus: $('c-status'),
};

/** 'ad' 公元后 / 'bc' 公元前。界面永远填正数，负号在提交时才拼上去 */
let composeEra = 'ad';
/** 分类是九选多（一到三个），和底栏筛选条共用同一张 CATEGORIES 表 */
let composeCats = [];

let people = { list: [], byId: new Map(), humans: [] };
let panelMode = null;   // 'person' | 'me' | 'crew'
/** 「我的」面板里正在输入恢复码时不整块重绘，否则输入框会被冲掉 */
let meRestoreMode = false;

let events = [];
let cv = null;
let view = { uc: 0.5, us: 1 };
let anim = null;
let activeCat = null;      // null = 全部
let dirty = true;
let currentDaily = null;
/**
 * 记的是「关掉的是哪一颗」，不是一个布尔值。
 *
 * 布尔值时时刻要复位：关闭后视野回到宽视野，而恢复动画经过「宽视野」的那一刻
 * 会把 dismissed 清掉，动画落地后卡片又自己弹回来。按 id 记就不需要复位，
 * 换一颗星、或者再点一次同一颗，都会重新出现。
 */
let dailyDismissedId = null;

/**
 * 点开一颗星之前的视野。
 *
 * 点星会把视图推到「刚好看得清这一颗」的跨度，这是对的；但关掉卡片以后
 * 留在那个尺度上就不对了——用户本来在全史里逛，看完一颗星被扔在 1 天的窗口里，
 * 只能再点一次「回到全史」，等于每次都丢掉上下文。
 * 所以离开浏览状态时记一笔，关闭时飞回去。用户自己缩放/平移过就作废：
 * 那时他已经接管了视野，再跳回去反而是打断。
 */
let viewMemo = null;

function rememberView() {
  if (!viewMemo) viewMemo = { uc: view.uc, us: view.us };
}

function restoreView(dur = 520) {
  if (!viewMemo) return;
  const m = viewMemo;
  viewMemo = null;
  animateTo(m.uc, m.us, dur);
}

/* ---------- 视图 ---------- */

function clampUc(uc, us) {
  const half = us / 2;
  return Math.min(1 - half, Math.max(half, uc));
}

function setView(uc, us) {
  view.us = Math.min(1, Math.max(U_MIN, us));
  view.uc = clampUc(uc, view.us);
  dirty = true;
}

function zoomAt(screenY, factor) {
  viewMemo = null;   // 用户自己动了缩放：返回点作废
  const pos = Math.min(1, Math.max(0, (screenY - cv.plot.y) / cv.plot.h));
  const uAt = view.uc - view.us / 2 + pos * view.us;
  let us = Math.min(1, Math.max(U_MIN, view.us * factor));
  let uc = uAt + us / 2 - pos * us;

  const snapped = snapSpan(clampUc(uc, us), us);
  if (snapped.label) {
    us = snapped.us;
    uc = uAt + us / 2 - pos * us;
  }
  setView(uc, us);
}

function panByPx(dyPx) {
  viewMemo = null;   // 同上：自己拖过了，就别再被拽回去
  setView(view.uc + (dyPx / cv.plot.h) * view.us, view.us);
}

function animateTo(uc, us, dur = 640) {
  anim = {
    from: { ...view },
    to: { uc: clampUc(uc, Math.min(1, Math.max(U_MIN, us))), us: Math.min(1, Math.max(U_MIN, us)) },
    t0: performance.now(),
    dur,
  };
}

function flyToEvent(ev) {
  rememberView();
  const u = yearToU(plotYear(ev));
  const prec = ev.time.start.precision;
  const targetDays = prec === 'DAY' ? 1 : prec === 'MONTH' ? 30 : 3650;
  animateTo(u, solveSpan(u, targetDays));
  closeResults();
}

/**
 * 选中一个事件：日级事件交给「每日一星」卡片，其余打开右侧抽屉。
 * 两者同时出现会互相遮挡，所以必须二选一。
 */
function selectEvent(ev, delay = 620) {
  dailyDismissedId = null;   // 再点一次同一颗星，卡片应该重新出现
  flyToEvent(ev);
  setSelected(ev.id);
  if (ev.time.start.precision === 'DAY') return;
  setTimeout(() => openDrawer(ev), delay);
}

/* ---------- 过滤 ---------- */

/** 当前视野跨度，每帧算一次。visible() 会被调用几百次，不能每次都重算对数。 */
let viewDays = spanInDays(0.5, 1);

/**
 * 这个视野里该画什么。规则来自 docs/02 §4 的精度分层表，改这里必须同步改那张表。
 *
 * 返回值三态：
 *   'point' —— 画成星点，可点、可标、可被扫描线点亮
 *   'haze'  —— 只留一层背景晕：精度不够（年精度在月视野里）或低 rank 在全史视野被聚合
 *   false   —— 不画
 */
function visible(ev) {
  if (activeCat && !ev.categories.includes(activeCat)) return false;
  const prec = ev.time.start.precision;

  // 日级视野：只画日精度。月/年精度在这时候连位置都是猜的
  if (viewDays < 30) return prec === 'DAY' ? 'point' : false;
  // 月级视野：日、月精度成星；年及更粗淡出为背景晕
  if (viewDays < 365) return prec === 'DAY' || prec === 'MONTH' ? 'point' : 'haze';
  // 年级视野：落到年就够用了
  if (viewDays <= 3650) return 'point';
  // 全史尺度：按 rank 聚合，1–2 级并入密度星云，不画单点
  return (ev.rank || 3) >= 3 ? 'point' : 'haze';
}

/* ---------- 绘制循环 ---------- */

function loop(now) {
  if (anim) {
    const t = Math.min(1, (now - anim.t0) / anim.dur);
    const e = 1 - Math.pow(1 - t, 3);
    const us = anim.from.us * Math.pow(anim.to.us / anim.from.us, e);
    const uc = anim.from.uc + (anim.to.uc - anim.from.uc) * e;
    view.us = us;
    view.uc = clampUc(uc, us);
    dirty = true;
    if (t >= 1) anim = null;
  }
  if (cv && cv.stepScan()) dirty = true;

  viewDays = spanInDays(view.uc, view.us);

  if (dirty && cv) {
    dirty = false;
    cv.setView(view.uc, view.us);
    cv.setFilter(visible);
    cv.draw();
    updateStats();
    updateScanReadout();
    updateDaily();
    renderSide();
  }
  requestAnimationFrame(loop);
}

/* ---------- 顶栏统计 ---------- */

function updateStats() {
  const from = uToYear(view.uc - view.us / 2);
  const to = uToYear(view.uc + view.us / 2);
  // 只数画成星点的：背景晕不算「在册」，否则顶栏说有 48 条、画布上只有 39 颗
  const n = events.filter((e) => visible(e) === 'point').length;
  el.statCount.textContent = `${n} / ${events.length} 条`;
  // 日级视野两端都落到「日」，正着读（早 → 晚）比顺着轴（晚 → 早）更像人话；
  // 同一天就只写一次，别显示成「11·11 — 11·11」
  const a = fmtWhen(from, viewDays);
  const b = fmtWhen(to, viewDays);
  el.statSpan.textContent = viewDays < 3 ? (a === b ? a : `${b} — ${a}`) : `${a} — ${b}`;

  // 尺度条高亮：按「当前跨度最接近哪一档」判，不是按点击历史判——
  // 用户用滚轮缩到 100 年时，高亮必须自己落到「百年」上。
  const u = nearestUnit();
  if (u !== lastUnit) {
    lastUnit = u;
    for (const b of el.units.children) b.classList.toggle('on', b.dataset.days === u);
  }
}

let lastUnit = '';

/** 跨度对数的最近邻。全史不是天数，单列一档 */
function nearestUnit() {
  if (view.us > 0.995) return 'all';
  let best = null;
  let bd = Infinity;
  for (const u of UNITS) {
    if (u.days == null) continue;
    const d = Math.abs(Math.log(viewDays / u.days));
    if (d < bd) { bd = d; best = u; }
  }
  return best ? String(best.days) : '';
}

/* ---------- 左侧星表 ---------- */

let sideSig = '';
let selectedId = null;

function inView(ev) {
  const u = yearToU(plotYear(ev));
  return u >= view.uc - view.us / 2 && u <= view.uc + view.us / 2;
}

function centuryLabel(year) {
  const y = Math.floor(year);
  if (y >= 0) return `${Math.max(1, Math.ceil((y + 1) / 100))} 世纪`;
  const bc = 1 - y;
  return `前 ${Math.ceil(bc / 100)} 世纪`;
}

function renderSide() {
  // 星表跟画布保持一致：只列画成星点的条目，背景晕不进名单
  const list = events.filter((e) => visible(e) === 'point' && inView(e))
    .sort((a, b) => b.time.start.astronomical_year - a.time.start.astronomical_year);

  const sig = list.length + '|' + (list[0]?.id || '') + '|' + (list[list.length - 1]?.id || '');
  el.sideCount.textContent = `${list.length} 条`;
  if (sig === sideSig) return;
  sideSig = sig;

  if (!list.length) {
    el.sideList.innerHTML = '<div class="sempty">这一段还没有条目。<br>换一段看看，或者往里加一条。</div>';
    return;
  }

  // 视野很宽时用更粗的分组，避免每世纪一个标题把列表切碎
  const coarse = uToYear(view.uc + view.us / 2) < uToYear(view.uc - view.us / 2) - 1200;
  const frag = document.createDocumentFragment();
  let lastKey = null;

  for (const ev of list) {
    const y = ev.time.start.astronomical_year;
    const key = coarse ? `${Math.floor(y / 500)}` : centuryLabel(y);
    if (key !== lastKey) {
      const g = document.createElement('div');
      g.className = 'sgroup';
      g.textContent = coarse
        ? (y >= 0 ? `${Math.floor(y / 500) * 500} — ${Math.floor(y / 500) * 500 + 499}` : `前 ${Math.abs(Math.floor(y / 500) * 500) + 500} — 前 ${Math.abs(Math.floor(y / 500) * 500) + 1}`)
        : key;
      frag.appendChild(g);
      lastKey = key;
    }
    const b = document.createElement('button');
    b.className = 'srow' + (ev.id === selectedId ? ' on' : '');
    const color = regionMeta(ev.region).color;
    b.innerHTML = `<span class="sd" style="background:${color};box-shadow:0 0 6px ${color}"></span>
      <span class="sbody"><span class="st">${esc(ev._title)}</span>
      <span class="sy">${esc(fmtYear(y))}</span></span>`;
    b.dataset.id = ev.id;
    b.onclick = () => selectEvent(ev, 240);
    frag.appendChild(b);
  }
  el.sideList.innerHTML = '';
  el.sideList.appendChild(frag);
}

function setSelected(id) {
  selectedId = id;
  for (const n of el.sideList.querySelectorAll('.srow')) {
    n.classList.toggle('on', n.dataset.id === id);
  }
  const on = el.sideList.querySelector('.srow.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
}

/** 星表随视野更新，但拖动过程中去抖，避免每帧重建 DOM */
let sideTimer = null;
function scheduleSide() {
  if (sideTimer) return;
  sideTimer = setTimeout(() => { sideTimer = null; renderSide(); }, 180);
}

/* ---------- 时间切片读数 ---------- */

function updateScanReadout() {
  const y = cv.scanCurrent;
  const inPlot = y > cv.plot.y - 2 && y < cv.plot.y + cv.plot.h + 2;
  el.scanReadout.hidden = !inPlot;
  if (!inPlot) return;
  el.scanReadout.style.top = y + 'px';
  el.scanReadout.classList.toggle('active', cv.scanActive);
  const label = fmtWhen(cv.scanYear(), viewDays);
  if (el.scanYear.textContent !== label) el.scanYear.textContent = label;
}

/* ---------- 每日一星 ---------- */

/**
 * 视野窗口内的日精度条目。
 *
 * 判定用 u 区间，不用「年份相差 1 年内」——后者会把同一年里别的日子也算进来，
 * 于是 7 天视野里明明只有一颗星，却因为同年还有第二条而不出现卡片。
 */
function dayEventsInView() {
  const lo = view.uc - view.us / 2;
  const hi = view.uc + view.us / 2;
  return events
    .filter((e) => e.time.start.precision === 'DAY')
    .filter((e) => {
      const u = yearToU(plotYear(e));
      return u >= lo && u <= hi;
    })
    .sort((a, b) => a.time.start.astronomical_year - b.time.start.astronomical_year);
}

function updateDaily() {
  if (viewDays > 7) {
    if (currentDaily) { el.daily.hidden = true; currentDaily = null; }
    return;
  }
  const list = dayEventsInView();
  if (list.length !== 1) {
    if (currentDaily) { el.daily.hidden = true; currentDaily = null; }
    return;
  }
  const ev = list[0];
  if (ev.id === dailyDismissedId) {
    if (currentDaily) { el.daily.hidden = true; currentDaily = null; }
    return;
  }
  if (currentDaily && currentDaily.id === ev.id && !el.daily.hidden) return;
  currentDaily = ev;
  renderDaily(ev);
  el.daily.hidden = false;
}

function renderDaily(ev) {
  el.dailyTitle.textContent = ev._title;
  el.dailyTime.textContent = fmtPrecise(ev.time.start);
  el.dailySummary.textContent = ev._summary || '';
  el.dailyClaims.innerHTML = '';
  const claims = ev.claims || [];
  if (!claims.length) {
    el.dailyClaims.innerHTML =
      '<div class="d-empty">这条还没有出处。按本项目的规矩，它现在是一颗「暗星」——等人来点亮。</div>';
  } else {
    for (const c of claims) {
      const d = document.createElement('div');
      d.className = 'd-claim';
      d.textContent = typeof c.statement === 'string' ? c.statement : c.statement?.zh || '';
      el.dailyClaims.appendChild(d);
    }
  }
  const idx = dayEventsAll().findIndex((e) => e.id === ev.id);
  const all = dayEventsAll();
  el.dailyPrev.disabled = idx <= 0;
  el.dailyNext.disabled = idx >= all.length - 1;
  el.dailyPrev.style.opacity = idx <= 0 ? 0.35 : 1;
  el.dailyNext.style.opacity = idx >= all.length - 1 ? 0.35 : 1;
}

function dayEventsAll() {
  return events
    .filter((e) => e.time.start.precision === 'DAY')
    .sort((a, b) => a.time.start.astronomical_year - b.time.start.astronomical_year);
}

function gotoDay(delta) {
  const all = dayEventsAll();
  if (!all.length) return;
  const idx = currentDaily ? all.findIndex((e) => e.id === currentDaily.id) : -1;
  const next = all[Math.min(all.length - 1, Math.max(0, idx + delta))];
  if (!next) return;
  dailyDismissedId = null;
  el.daily.hidden = true;
  currentDaily = null;
  const u = yearToU(plotYear(next));
  animateTo(u, solveSpan(u, 1), 700);
}

/* ---------- 抽屉 ---------- */

function openDrawer(ev) {
  // 面板和抽屉抢同一块注意力，也会抢 hash，只留一个
  if (panelMode) closePanel(false);
  const meta = regionMeta(ev.region);
  const start = ev.time.start;
  const end = ev.time.end;
  const r = evRange(ev);

  const bits = [];
  // 放大过就别让人自己找回来的路。这不是「关闭」，是「回到刚才那一片星空」
  bits.push(`<button class="d-back" data-back>← 返回星图</button>`);
  bits.push(`<div class="d-kicker">
      <span class="d-dot" style="background:${meta.color};box-shadow:0 0 8px ${meta.color}"></span>
      ${meta.zh} · ${kindLabel(ev.kind)}${ev._local ? ' · 本机草稿' : ''}
    </div>`);
  bits.push(`<h2 class="d-title">${esc(ev._title)}</h2>`);
  bits.push(`<div class="d-year">${esc(fmtPrecise(start))}${end ? ' – ' + esc(fmtPrecise(end)) : ''}</div>`);

  const unc = r.to - r.from;
  const rawLine = start.raw ? `原始纪年：${esc(start.raw)}` : '原始纪年：未记录';
  const uncLine = unc > 0 ? `　·　断代误差 ±${Math.round(unc)} 年` : '';
  bits.push(`<div class="d-raw">${rawLine}${uncLine}</div>`);

  // 正文按空行/换行分段。百科条目少则一两句、多则上千字，都不能压成一行
  if (ev._summary) {
    const paras = String(ev._summary).split(/\r?\n+/).map((s) => s.trim()).filter(Boolean);
    bits.push(`<div class="d-summary">${paras.map((p) => `<p>${esc(p)}</p>`).join('')}</div>`);
  }

  // 图片：本机提交带上来的照片。点一张铺满抽屉，再点还原
  if (ev.images?.length) {
    bits.push(`<div class="d-gallery">${ev.images.map((src, i) =>
      `<button class="d-shot" data-shot="${i}"><img src="${src}" alt="条目配图 ${i + 1}" loading="lazy" /></button>`).join('')}</div>`);
  }

  const flags = [];
  if (ev.historicity === 'disputed' || ev.status === 'disputed') flags.push('<span class="d-flag flag-disputed">学界有争议</span>');
  if (ev.historicity === 'legendary') flags.push('<span class="d-flag flag-legendary">传说</span>');
  if (ev.status === 'draft') flags.push('<span class="d-flag flag-draft">未审核</span>');
  if (ev.provenance?.ai_assisted) flags.push('<span class="d-flag flag-ai">AI 辅助起草</span>');

  bits.push(`<div class="d-section">
      <h4>分类</h4>
      <div class="d-tags">
        ${ev.categories.map((c) => `<span class="d-tag">${catLabel(c)}</span>`).join('')}
        ${flags.join('')}
      </div>
    </div>`);

  const claims = ev.claims || [];
  bits.push(`<div class="d-section"><h4>史料与出处（${claims.length}）</h4>`);
  if (!claims.length) {
    bits.push(`<div class="d-empty">还没有出处。按本项目的规矩，这条不满足发布条件，目前是一颗待点亮的暗星。</div>
      <a class="p-act" href="${NEW_ISSUE}" target="_blank" rel="noopener">我来补一条出处 →</a>`);
  } else {
    for (const c of claims) {
      const st = typeof c.statement === 'string' ? c.statement : c.statement?.zh || '';
      const url = c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(shortUrl(c.url))}</a>` : '无链接';
      bits.push(`<div class="d-claim">${esc(st)}<br><span style="color:var(--dim2);font-size:11px">${esc(c.source_type)} · ${esc(c.license || '许可未记')} · </span>${url}</div>`);
    }
    // 本机草稿的来源就是自己填的那个链接，「去纠错」没有意义
    if (!ev._local) {
      bits.push(`<a class="p-act" href="${NEW_ISSUE}" target="_blank" rel="noopener">发现哪里不对？去纠错 →</a>`);
    }
  }
  bits.push('</div>');

  // 署名：一颗星上能看见是谁做的，这是贡献墙的承诺（docs/03 §6）
  const credits = ev.credits || [];
  const creditHtml = credits.length
    ? credits.map((c) => {
        const p = people.byId.get(c.by);
        // 本机署名没有注册表条目，名字就记在 note 里
        const nm = p ? p.name : c.by === '__local' ? c.note || '本机署名' : c.by;
        const tag = ROLE_LABEL[c.role] || c.role;
        return p && !p.system
          ? `<button class="d-credit" data-person="${esc(c.by)}">${esc(nm)}<i>${esc(tag)}</i></button>`
          : `<span class="d-credit plain">${esc(nm)}<i>${esc(tag)}</i></span>`;
      }).join('')
    : '<span class="d-credit plain">未记录署名</span>';

  bits.push(`<div class="d-section"><h4>记录</h4>
      <div class="d-raw" style="margin:0">
        编号 <span class="mono">${ev.id}</span>　·　${esc(ev._topic)}<br>
        ${ev.provenance?.ai_model ? '起草：' + esc(ev.provenance.ai_model) : '起草：人工'}
      </div>
      <div class="d-credits">${creditHtml}</div>
    </div>`);

  const fav = store.isFav(ev.id);
  bits.push(`<button class="d-fav ${fav ? 'on' : ''}" data-fav="${esc(ev.id)}">
      <span>${fav ? '★' : '☆'}</span>${fav ? '已收进观测台' : '收进我的观测台'}
    </button>`);

  if (ev._local) {
    bits.push(`<button class="d-del" data-del="${esc(ev.id)}">删掉这条（只删本机）</button>`);
  }

  el.drawerBody.innerHTML = bits.join('');
  el.drawerBody.scrollTop = 0;
  el.drawer.classList.add('open');
  el.drawer.setAttribute('aria-hidden', 'false');
  // 本机草稿不是数据里的一条：不进阅读记录，也不占 #/e/ 深链
  if (!ev._local) {
    store.markRead(ev.id);
    history.replaceState(null, '', `#/e/${ev.slug}`);
  }
}

/**
 * 本机草稿 → 可绘制/可展示的伪条目。
 * 复用抽屉与星图那一套，是因为「加的东西长什么样」应该在加完那一刻就看到，
 * 而不是等它被合并进仓库才第一次见到。
 */
function draftToEvent(d) {
  const region = d.region || 'ea';
  const y = d.year != null ? d.year : NOW;
  return {
    id: d.id,
    slug: d.id,
    kind: 'point',
    title: { zh: d.title },
    summary: { zh: d.note },
    time: { start: { astronomical_year: y, precision: 'YEAR', raw: d.year != null ? `${d.year} 年（自填）` : '年份未填' }, end: null },
    places: [],
    region,
    civilizations: [],
    categories: Array.isArray(d.categories) && d.categories.length ? d.categories.slice(0, 3) : ['culture'],
    rank: 3,
    historicity: 'documented',
    part_of: null,
    related: [],
    claims: d.url ? [{ statement: '本机记录的一条来源', url: d.url, source_type: 'user-link', license: '未记' }] : [],
    status: 'draft',
    provenance: { ai_assisted: false, created_at: d.at },
    credits: observer.id
      // 署名挂在本机观测者 id 上，不写 '__local'——后者不在 people.json 里，
      // 永远进不了计分。补出处/纠错按 verify 计，新增按 author 计（定价表最低两档）。
      ? [{
        by: observer.id,
        role: d.kind === 'fix' ? 'verify' : 'author',
        at: d.at,
        note: d.name || observer.name,
      }]
      : [],
    images: d.images || [],
    _title: d.title,
    _summary: d.note,
    _topic: '我的提交',
    _local: true,
  };
}

/**
 * 本机草稿 → 星图能画的条目。
 *
 * 以前「发布」只是写进 localStorage，星图读的是 data/ 的 JSON，两边不通，
 * 于是用户点了发布、在星图上找不到自己那条。`events` 是星图唯一的数据源，
 * 所以草稿也必须进这个数组——只是要带 _local，让人一眼看出它还没进公共库。
 */
function localDraftEvents() {
  return drafts.items().map((d) => {
    const ev = draftToEvent(d);
    ev._regionIndex = REGIONS.findIndex((r) => r.id === ev.region);
    ev._jx = jitter(ev.id);
    return ev;
  });
}

/** 草稿增删之后重画：只换 events 数组，视野和缩放一律不动 */
function refreshLocalStars() {
  const mine = new Set(localDraftEvents().map((e) => e.id));
  events = events.filter((e) => !e._local || mine.has(e.id));
  for (const ev of localDraftEvents()) {
    if (!events.some((e) => e.id === ev.id)) events.push(ev);
  }
  cv.setEvents(events);
  dirty = true;
}

/**
 * 关抽屉。默认把视野送回点开这颗星之前的位置——
 * 放大是为了看清一颗星，不是为了离开原来的地方。
 */
function closeDrawer(restore = true) {
  const wasOpen = el.drawer.classList.contains('open');
  el.drawer.classList.remove('open');
  el.drawer.setAttribute('aria-hidden', 'true');
  history.replaceState(null, '', location.pathname + location.search);
  if (wasOpen && restore) restoreView();
}

/** 关掉「每日一星」卡片，同样回到原来的视野 */
function closeDaily() {
  if (el.daily.hidden) return;
  dailyDismissedId = currentDaily ? currentDaily.id : null;
  el.daily.hidden = true;
  currentDaily = null;
  restoreView();
}

function kindLabel(k) {
  return { point: '瞬时事件', span: '持续事件', process: '长程过程', series: '事件集' }[k] || k;
}

/* ---------- 搜索 ---------- */

let searchTimer = null;

function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 120);
}

function runSearch() {
  const q = el.search.value.trim().toLowerCase();
  if (!q) { closeResults(); return; }

  const hits = events
    .filter((e) => {
      const hay = `${e._title} ${e._summary} ${e.slug} ${fmtYear(e.time.start.astronomical_year)}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 8);

  if (!hits.length) {
    el.results.innerHTML = '<div class="r-empty">没有找到。也许这正是该被点亮的那颗暗星。</div>';
    el.results.hidden = false;
    return;
  }

  el.results.innerHTML = '';
  for (const ev of hits) {
    const b = document.createElement('button');
    b.innerHTML = `${esc(ev._title)}<span class="r-year">${esc(fmtYear(ev.time.start.astronomical_year))}</span>`;
    b.onclick = () => {
      el.search.value = '';
      closeResults();
      selectEvent(ev);
    };
    el.results.appendChild(b);
  }
  el.results.hidden = false;
}

function closeResults() { el.results.hidden = true; }

/* ---------- 分类胶囊 ---------- */

function buildLegend() {
  const box = $('legend');
  if (!box) return;
  box.innerHTML = '';
  for (const r of REGIONS) {
    const sp = document.createElement('span');
    sp.className = 'legend-item';
    sp.innerHTML = `<i style="background:${r.color};box-shadow:0 0 6px ${r.color}"></i>${r.zh}`;
    box.appendChild(sp);
  }
}

function buildPills() {
  const all = document.createElement('button');
  all.className = 'pill';
  all.textContent = '全部';
  all.setAttribute('aria-pressed', 'true');
  all.onclick = () => {
    activeCat = null;
    [...el.pills.children].forEach((c) => c.setAttribute('aria-pressed', 'false'));
    all.setAttribute('aria-pressed', 'true');
    dirty = true;
  };
  el.pills.appendChild(all);

  for (const c of CATEGORIES) {
    const b = document.createElement('button');
    b.className = 'pill';
    b.textContent = c.zh;
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => {
      const on = b.getAttribute('aria-pressed') === 'true';
      [...el.pills.children].forEach((x) => x.setAttribute('aria-pressed', 'false'));
      if (on) { activeCat = null; all.setAttribute('aria-pressed', 'true'); }
      else { activeCat = c.id; b.setAttribute('aria-pressed', 'true'); }
      dirty = true;
    };
    el.pills.appendChild(b);
  }
}

/* ---------- 输入 ---------- */

function bindInput() {
  // 滚轮：默认上下平移，Ctrl/Cmd 缩放
  el.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      zoomAt(e.clientY - el.canvas.getBoundingClientRect().top, Math.exp(e.deltaY * 0.0022));
    } else {
      panByPx(e.deltaY * 1.1);
    }
  }, { passive: false });

  // 拖拽
  let dragging = false, lastY = 0, moved = 0;
  el.canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragging = true; lastY = e.clientY; moved = 0;
    el.canvas.classList.add('dragging');
    el.canvas.setPointerCapture(e.pointerId);
  });
  el.canvas.addEventListener('pointermove', (e) => {
    const rect = el.canvas.getBoundingClientRect();
    if (dragging) {
      const dy = e.clientY - lastY;
      lastY = e.clientY;
      moved += Math.abs(dy);
      if (moved > 3) panByPx(-dy);
      el.hint.style.opacity = 0;
      return;
    }
    // 时间切片：指针横移即切出同一时刻；触摸设备不跟随，避免手指挡住
    if (e.pointerType !== 'touch') {
      const py = e.clientY - rect.top;
      cv.scanActive = true;
      cv.setScan(Math.min(cv.plot.y + cv.plot.h - 1, Math.max(cv.plot.y, py)));
    }

    const hit = cv.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    cv.hover = hit;
    el.canvas.style.cursor = hit ? 'pointer' : 'crosshair';
    showTip(hit, e.clientX, e.clientY);
    dirty = true;
  });
  el.canvas.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    el.canvas.classList.remove('dragging');
    if (moved <= 3) {
      const rect = el.canvas.getBoundingClientRect();
      const hit = cv.hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) selectEvent(hit.ev);
    }
  });
  el.canvas.addEventListener('pointerleave', () => {
    cv.hover = null;
    cv.scanActive = false;
    cv.setScan(null);
    dirty = true;
    hideTip();
  });

  // 双指缩放
  const pts = new Map();
  let pinchStart = 0, pinchUs = 1;
  el.canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      pts.clear();
      for (const t of e.touches) pts.set(t.identifier, t);
      pinchStart = dist(e.touches);
      pinchUs = view.us;
    }
  }, { passive: true });
  el.canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchStart > 0) {
      e.preventDefault();
      const d = dist(e.touches);
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - el.canvas.getBoundingClientRect().top;
      zoomAt(cy, pinchUs / view.us * (pinchStart / d));
    }
  }, { passive: false });
  el.canvas.addEventListener('touchend', () => { pinchStart = 0; }, { passive: true });

  // 键盘
  window.addEventListener('keydown', (e) => {
    const ae = document.activeElement;
    const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable);
    // 在输入框里打字时只认 Esc，否则「安史之乱」里的 c 会顺手把悬浮窗打开
    if (typing && e.key !== 'Escape') return;
    if (e.key === 'ArrowDown') { panByPx(-60); e.preventDefault(); }
    if (e.key === 'ArrowUp') { panByPx(60); e.preventDefault(); }
    if (e.key === '+' || e.key === '=') zoomAt(cv.plot.y + cv.plot.h / 2, 0.8);
    if (e.key === '-') zoomAt(cv.plot.y + cv.plot.h / 2, 1.25);
    if (e.key === 'Escape') {
      if (!el.compose.hidden) closeCompose();
      else if (!el.gate.hidden) closeGate();
      else if (panelMode) closePanel();
      else if (el.drawer.classList.contains('open')) closeDrawer();
      else if (!el.daily.hidden) closeDaily();
    }
    if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && el.compose.hidden) openCompose();
    if (e.key === 'm' || e.key === 'M') {
      panelMode === 'me' ? closePanel() : openPanel('me');
    }
    if (e.key === '[') { el.sideOpen.hidden ? el.sideToggle.click() : el.sideOpen.click(); }
  });

  $('zoom-in').onclick = () => zoomAt(cv.plot.y + cv.plot.h / 2, 0.78);
  $('zoom-out').onclick = () => zoomAt(cv.plot.y + cv.plot.h / 2, 1.28);
  $('zoom-reset').onclick = () => { viewMemo = null; animateTo(0.5, 1, 700); };

  el.sideToggle.onclick = () => {
    el.side.classList.add('collapsed');
    el.sideOpen.hidden = false;
    dirty = true;
    setTimeout(() => { cv.resize(); dirty = true; }, 240);
  };
  el.sideOpen.onclick = () => {
    el.side.classList.remove('collapsed');
    el.sideOpen.hidden = true;
    dirty = true;
    setTimeout(() => { cv.resize(); dirty = true; }, 240);
  };

  el.drawerClose.onclick = closeDrawer;

  /* 面板：入口、关闭、内部点击 */
  el.navMe.onclick = () => (panelMode === 'me' ? closePanel() : openPanel('me'));
  el.navCrew.onclick = () =>
    panelMode === 'crew' || panelMode === 'person' ? closePanel() : openPanel('crew');
  el.panelClose.onclick = () => closePanel();

  // 昵称是就地编辑的一个 input：边打边存，不弹窗、不点保存
  el.panelBody.addEventListener('input', (e) => {
    if (e.target.id === 'me-name') {
      drafts.setName(e.target.value);
      // 有身份就顺手改名；id 跟着恢复码走，改昵称不影响积分归属
      if (observer.get()) observer.adopt(e.target.value);
    }
    if (e.target.id === 'obs-code') setMeHint('');
  });
  el.panelBody.addEventListener('change', (e) => {
    // 只写了昵称、还没提交过：落到 change 再建身份，免得边打字边生成
    if (e.target.id === 'me-name' && !observer.get() && e.target.value.trim()) {
      observer.adopt(e.target.value);
      renderMe();
    }
  });

  /* 参与：悬浮按钮 → 悬浮窗。这是全站唯一的「动手」入口，所以从顶栏挪到了拇指边 */
  el.fab.onclick = () => openCompose();
  el.composeClose.onclick = closeCompose;
  el.compose.addEventListener('click', (e) => { if (e.target === el.compose) closeCompose(); });
  el.composeTabs.addEventListener('click', (e) => {
    const b = e.target.closest('.ctab');
    if (b) setKind(b.dataset.kind);
  });
  el.cImgAdd.onclick = () => el.cImg.click();
  el.cImg.onchange = async () => {
    const room = MAX_IMAGES - composeImages.length;
    const files = [...el.cImg.files].slice(0, Math.max(0, room));
    el.cImg.value = '';
    if (room <= 0) { setStatus(`一条最多 ${MAX_IMAGES} 张`, 'warn'); return; }
    el.cImgAdd.disabled = true;
    setStatus('正在压缩图片…');
    const { images, skipped } = await prepareImages(files);
    el.cImgAdd.disabled = false;
    composeImages.push(...images);
    renderThumbs();
    setStatus(skipped ? `${skipped} 张没读进来` : '');
  };
  el.cThumbs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-drop]');
    if (!b) return;
    composeImages.splice(Number(b.dataset.drop), 1);
    renderThumbs();
  });
  el.cSave.onclick = saveCompose;
  el.cClose2.onclick = closeCompose;
  el.cData.onclick = copyData;
  // 纪元年是个二选一开关：点了就换，不让人自己敲负号
  el.cEra.addEventListener('click', (e) => {
    const b = e.target.closest('[data-era]');
    if (b) setEra(b.dataset.era);
  });
  el.cCats.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (b) toggleCat(b.dataset.cat);
  });
  el.cYear.addEventListener('input', () => {
    // 只留数字：粘进来一个「公元前 1600」也能用
    const clean = el.cYear.value.replace(/[^\d]/g, '').slice(0, 5);
    if (clean !== el.cYear.value) el.cYear.value = clean;
    el.cYear.classList.remove('bad');
  });

  /* 时间尺度：点哪个就缩到那个跨度，中心不动 */
  el.units.addEventListener('click', (e) => {
    const b = e.target.closest('.unit');
    if (!b) return;
    viewMemo = null;
    if (b.dataset.days === 'all') { animateTo(0.5, 1, 700); return; }
    const days = Number(b.dataset.days);
    const u = view.uc;
    animateTo(u, solveSpan(u, days), 620);
  });

  el.panelBody.addEventListener('click', (e) => {
    const person = e.target.closest('[data-person]');
    if (person) { openPanel('person', person.dataset.person); return; }

    // 我的提交：点开就是它加进星图后的样子，图片也在里面
    const own = e.target.closest('[data-own]');
    if (own) {
      const d = drafts.get(own.dataset.own);
      // 用星图里那一份对象（带 _jx / _regionIndex），而不是新转一份，
      // 这样 flyToEvent 才能真的飞到那颗星；光开抽屉会让人找不到它在哪
      const ev = events.find((e) => e._local && e.id === d?.id) || (d ? draftToEvent(d) : null);
      if (ev) selectEvent(ev);
      return;
    }

    const row = e.target.closest('[data-ev]');
    if (row) {
      const ev = findEvent(events, row.dataset.ev);
      if (ev) selectEvent(ev);
      return;
    }

    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'crew') { openPanel('crew'); return; }
    if (act.dataset.act === 'join') { closePanel(); openCompose(); return; }
    if (act.dataset.act === 'gate') { openGate(); return; }
    if (act.dataset.act === 'obs-copy') {
      copyText(formatCode(observer.code || '')).then((ok) => {
        act.textContent = ok ? '已复制' : '复制失败';
        setTimeout(() => { act.textContent = '复制'; }, 1600);
      });
      return;
    }
    if (act.dataset.act === 'obs-restore') { meRestoreMode = true; renderMe(); setTimeout(() => $('obs-code')?.focus(), 30); return; }
    if (act.dataset.act === 'obs-cancel') { meRestoreMode = false; renderMe(); return; }
    if (act.dataset.act === 'obs-apply') {
      const code = normalizeCode($('obs-code')?.value || '');
      if (!code) { setMeHint('恢复码是 8 位，字母数字都算，中间那道横杠可写可不写'); return; }
      observer.restore(code, drafts.name);
      meRestoreMode = false;
      renderMe();
      return;
    }
    if (act.dataset.act === 'signout') {
      act.disabled = true;
      act.textContent = '正在退出…';
      auth.signOut().then(() => { renderMe(); updateAccount(); });
      return;
    }
    if (act.dataset.act === 'clear') {
      // 二次确认直接在按钮上做，不弹窗——弹窗会打断正在看的东西
      if (act.dataset.armed) {
        store.clear();
        renderMe();
      } else {
        act.dataset.armed = '1';
        act.textContent = '确定清空？再点一次';
      }
    }
  });

  /* 抽屉里的收藏与署名 */
  el.drawerBody.addEventListener('click', (e) => {
    const back = e.target.closest('[data-back]');
    if (back) { closeDrawer(); return; }
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      const on = store.toggleFav(fav.dataset.fav);
      fav.classList.toggle('on', on);
      fav.innerHTML = `<span>${on ? '★' : '☆'}</span>${on ? '已收进观测台' : '收进我的观测台'}`;
      syncFavs();
      return;
    }
    const person = e.target.closest('[data-person]');
    if (person) {
      closeDrawer();
      openPanel('person', person.dataset.person);
    }

    const shot = e.target.closest('[data-shot]');
    if (shot) { shot.classList.toggle('expanded'); return; }

    // 删本机草稿：二次确认做在按钮上，不弹窗打断
    const del = e.target.closest('[data-del]');
    if (del) {
      if (!del.dataset.armed) {
        del.dataset.armed = '1';
        del.textContent = '再点一次确认删掉';
        return;
      }
      drafts.remove(del.dataset.del);
      refreshLocalStars();
      closeDrawer(false);
      if (panelMode === 'me') renderMe();
    }
  });
  el.search.addEventListener('input', onSearchInput);  el.search.addEventListener('blur', () => setTimeout(closeResults, 160));
  el.dailyPrev.onclick = () => gotoDay(-1);
  el.dailyNext.onclick = () => gotoDay(1);

  // 点背景或右上角关闭「每日一星」，都回到原来那颗星所在的视野
  el.daily.addEventListener('click', (e) => {
    if (e.target === el.daily) closeDaily();
  });
  el.dailyClose.onclick = closeDaily;

  // 窗口从宽变窄（旋转、拖小窗口）时把星表收起来：宽屏时它是一栏，
  // 窄屏时它是覆盖层，留着展开会盖掉半张星图。
  let narrow = window.innerWidth <= 900;
  window.addEventListener('resize', () => {
    const now = window.innerWidth <= 900;
    if (now !== narrow) {
      narrow = now;
      if (now && !el.side.classList.contains('collapsed')) {
        el.side.classList.add('collapsed');
        el.sideOpen.hidden = false;
      } else if (!now && !panelMode) {
        el.side.classList.remove('collapsed');
        el.sideOpen.hidden = true;
      }
    }
    cv.resize();
    dirty = true;
  });
}

/* ---------- 悬浮提示 ---------- */

let tipEl = null;
function showTip(hit, x, y) {
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.style.cssText = `position:fixed;z-index:80;pointer-events:none;padding:7px 10px;border-radius:8px;
      background:rgba(8,13,22,.95);border:1px solid rgba(120,155,205,.22);font-size:12px;color:#dfe9f8;
      line-height:1.5;max-width:280px;box-shadow:0 8px 24px rgba(0,0,0,.5);transition:opacity .12s`;
    document.body.appendChild(tipEl);
  }
  if (!hit) { tipEl.style.opacity = 0; return; }
  tipEl.innerHTML = `${esc(hit.ev._title)}<span style="color:#64748b;margin-left:6px">${esc(fmtYear(evRange(hit.ev).point))}</span>`;
  tipEl.style.opacity = 1;
  tipEl.style.left = Math.min(window.innerWidth - 300, x + 14) + 'px';
  tipEl.style.top = Math.max(60, y - 40) + 'px';
}
function hideTip() { if (tipEl) tipEl.style.opacity = 0; }

/* ---------- 面板：贡献者主页 / 我的观测台 / 名录 ---------- */

/**
 * 三块内容共用一块面板，理由不是省代码，是它们回答同一个问题：
 * 「这些星和某个人是什么关系」。放在左边，星图留在视野里，
 * 因为「他的星在整幅星图上占多少」正是这页要说的话。
 */
/**
 * 面板打开前星表是不是展开的。
 * 面板要盖住星表，但关掉面板以后星表得回来——否则读完一页，
 * 左边只剩一条 22px 的把手，用户会以为列表被弄丢了。
 */
let sideWasOpen = false;

function openPanel(mode, key = null, push = true) {
  // 恢复码输入框只在这次打开里有效，重进不该还挂着上次没提交的半截输入
  meRestoreMode = false;
  panelMode = mode;
  el.panel.classList.add('open');
  el.panel.setAttribute('aria-hidden', 'false');
  el.navMe.classList.toggle('on', mode === 'me');
  el.navCrew.classList.toggle('on', mode === 'crew' || mode === 'person');

  // 星表让位。面板盖在星表上会两层抽屉打架
  sideWasOpen = !el.side.classList.contains('collapsed');
  if (sideWasOpen) {
    el.side.classList.add('collapsed');
    el.sideOpen.hidden = false;
    setTimeout(() => { cv.resize(); dirty = true; }, 240);
  }

  renderPanel(key);

  if (push) {
    const h = mode === 'person' ? `#/u/${key}` : `#/${mode}`;
    if (location.hash !== h) history.replaceState(null, '', h);
  }
}

function closePanel(clearHash = true) {
  panelMode = null;
  el.panel.classList.remove('open');
  el.panel.setAttribute('aria-hidden', 'true');
  el.navMe.classList.remove('on');
  el.navCrew.classList.remove('on');
  cv.setHighlight(null);
  dirty = true;

  // 窄屏的星表是覆盖式抽屉，自动弹出来会挡住刚看的东西，所以只在宽屏恢复
  if (sideWasOpen && window.innerWidth > 900) {
    el.side.classList.remove('collapsed');
    el.sideOpen.hidden = true;
    setTimeout(() => { cv.resize(); dirty = true; }, 240);
  }
  sideWasOpen = false;

  if (clearHash) history.replaceState(null, '', location.pathname + location.search);
}

/* ---------- 观测者登记 ---------- */

let pushTimer = 0;

/** 顶栏账号位：登录了显示名字和头像，没登录显示「登记」。服务没部署就整个不出现。 */
function updateAccount() {
  if (!auth.configured) { el.navAccount.hidden = true; return; }
  el.navAccount.hidden = false;

  const me = auth.user;
  if (me) {
    el.navAccount.classList.add('signed');
    el.accountLabel.textContent = me.name || me.login;
    el.navAccount.title = `@${me.login} · 打开观测台`;
    if (me.avatar) {
      el.accountAva.src = me.avatar;
      el.accountAva.hidden = false;
      el.accountIco.hidden = true;
    }
  } else {
    el.navAccount.classList.remove('signed');
    el.accountLabel.textContent = '登记';
    el.navAccount.title = '登记观测台，让收藏跟着账号走';
    el.accountAva.hidden = true;
    el.accountAva.removeAttribute('src');
    el.accountIco.hidden = false;
  }
}

/**
 * 回调失败时给的是人话，不是错误码。
 * 用户不需要知道 state 是什么，只需要知道「再点一次就好」。
 */
const GATE_ERR = {
  state: '这次登记的凭据对不上，可能是重复打开了旧链接。回到这里重新点一次就好。',
  expired: '授权等得太久，已经过期了。再点一次就好。',
  token: 'GitHub 没有给出授权。可能是点了取消，也可能是应用配置不对。',
  user: '拿到了授权，但读不到账号信息。稍后再试，或者去 GitHub 看看应用是否被限制。',
  missing: '回调缺了参数。重新点一次登记。',
};

function openGate(err) {
  if (!auth.configured) { openPanel('me'); return; }

  el.gate.hidden = false;
  el.gate.setAttribute('aria-hidden', 'false');

  const old = el.gate.querySelector('.gate-err');
  if (old) old.remove();

  const msg = typeof err === 'string' ? GATE_ERR[err] || '' : '';
  if (msg) {
    const p = document.createElement('p');
    p.className = 'gate-err';
    p.textContent = msg;
    el.gateLogin.insertAdjacentElement('beforebegin', p);
  }

  if (!el.gateLogin.dataset.idle) el.gateLogin.dataset.idle = el.gateLogin.textContent;
  el.gateLogin.disabled = false;
  el.gateLogin.textContent = el.gateLogin.dataset.idle;

  if (location.hash !== '#/login') history.replaceState(null, '', '#/login');
}

function closeGate() {
  el.gate.hidden = true;
  el.gate.setAttribute('aria-hidden', 'true');
  if (location.hash === '#/login') history.replaceState(null, '', location.pathname);
}

/** 收藏变动后推云端。防抖，连点不会打出一串请求。 */
function syncFavs() {
  if (!auth.signedIn) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { auth.pushFavorites(store.favorites()); }, 700);
}

/**
 * 登录后把本机收藏和云端合并。
 * 两边都是同一个人自己的记录，取并集不会丢东西；合并完反向写一次，
 * 让另一台设备下次打开也看得到。
 */
async function mergeFavs() {
  const remote = await auth.pullFavorites();
  if (!remote) return;
  const local = store.favorites();
  const union = [...new Set([...local, ...remote])];
  if (union.length !== local.length) store.setFavorites(union);
  await auth.pushFavorites(union);
}

el.navAccount.addEventListener('click', () => {
  if (!auth.configured) return;
  if (auth.signedIn) openPanel('me');
  else openGate();
});

el.gateLogin.addEventListener('click', () => {
  el.gateLogin.disabled = true;
  el.gateLogin.textContent = '正在跳转 GitHub…';
  auth.login();
});

el.gateSkip.addEventListener('click', closeGate);
el.gateClose.addEventListener('click', closeGate);
el.gate.addEventListener('click', (e) => { if (e.target === el.gate) closeGate(); });

function renderPanel(key) {
  if (panelMode === 'person') renderPerson(key);
  else if (panelMode === 'me') renderMe();
  else if (panelMode === 'crew') renderCrew();
}

/** 积分条：四个科目并排。分母用本人最高的一项，不是满分——看的是结构，不是进度 */
function scoreBars(totals) {
  const max = Math.max(1, ...Object.values(totals));
  return Object.keys(PRICING).map((r) => {
    const v = totals[r] || 0;
    return `<div class="p-bar-row ${v ? '' : 'zero'}">
        <span class="p-bar-l">${ROLE_LABEL[r]}</span>
        <span class="p-bar-t"><i style="width:${(v / max) * 100}%"></i></span>
        <span class="p-bar-v">${v || '—'}</span>
      </div>`;
  }).join('');
}

function ledgerRows(list, emptyText) {
  if (!list.length) return `<div class="p-empty">${emptyText}</div>`;
  return list.map((item) => {
    const ev = item.ev;
    const tag = ROLE_LABEL[item.role] || item.role;
    const yr = fmtYear(evRange(ev).point);
    return `<button class="p-row" data-ev="${esc(ev.slug)}">
        <span class="p-row-tag">${esc(tag)}</span>
        <span class="p-row-name">${esc(ev._title)}</span>
        <span class="p-row-meta">${esc(yr)}</span>
      </button>`;
  }).join('');
}

function renderPerson(id) {
  const p = people.byId.get(id);

  if (!p) {
    cv.setHighlight(null);
    dirty = true;
    el.panelBody.innerHTML = `<div class="p-kicker">贡献者 · Contributor</div>
      <h3 class="p-name">查无此人</h3>
      <div class="p-empty">注册表里没有 <span class="mono">${esc(id)}</span> 这条记录。<br>
      贡献者要先登记在 <span class="mono">data/people.json</span>，条目才能署他的名。</div>`;
    return;
  }

  if (p.system) {
    const own = events.filter((ev) => (ev.credits || []).some((c) => c.by === p.id));
    cv.setHighlight(own.length ? own.map((e) => e.id) : null);
    dirty = true;
    el.panelBody.innerHTML = `
      <div class="p-kicker">来源说明 · Provenance</div>
      <h3 class="p-name">${esc(p.name)}</h3>
      <div class="p-sub">这不是一个人，是一个来源标记</div>
      <div class="p-sec"><p>${esc(p.note || '')}</p></div>
      <div class="p-sec">
        <h4>它起草了什么</h4>
        <ul class="p-works">${(p.works || []).map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
        <p style="margin-top:12px">现有所涉条目 <b class="mono">${own.length}</b> 条，已在星图上高亮。</p>
      </div>
      <div class="p-sec">
        <h4>为什么不署给某个人</h4>
        <p>把 AI 的产出记成某个人的名字，等于让他替没核过的内容背书。
        这类条目要等真人认领、补上出处之后，才算被点亮，才开始计分。</p>
      </div>`;
    return;
  }

  const rec = personRecord(events, id);
  // 一条都没有时不压暗：整幅全黑会像渲染失败，而这件事文字已经说明白了
  cv.setHighlight(rec.eventIds.size ? rec.eventIds : null);
  dirty = true;

  const joined = p.joined ? `${esc(p.joined)} 加入` : '';
  const gh = p.github
    ? `<a href="https://github.com/${esc(p.github)}" target="_blank" rel="noopener">@${esc(p.github)}</a>`
    : '未绑定 GitHub';
  const roles = (p.roles || []).map((r) => `<span class="p-role">${esc(r)}</span>`).join('');

  const works = (p.works || []).length
    ? `<div class="p-sec">
         <h4>署名之外的</h4>
         <ul class="p-works">${p.works.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
         <p style="margin-top:10px">这些不进积分——积分只算条目上的可核查动作。</p>
       </div>`
    : '';

  const zeroNote = rec.score === 0
    ? `<div class="p-empty">还没有可计分的行为。积分只认条目上的事：新增一条、补一条出处、纠一个错。</div>`
    : '';

  el.panelBody.innerHTML = `
    <div class="p-kicker">贡献者 · Contributor</div>
    <h3 class="p-name">${esc(p.name)}</h3>
    <div class="p-sub">${gh}<br>${joined}</div>
    ${roles ? `<div class="p-roles">${roles}</div>` : ''}

    <div class="p-score">
      <span class="p-score-n">${rec.score}</span>
      <span class="p-score-u">分</span>
      <span class="p-score-cap">按 docs/03 §4 定价实算</span>
    </div>
    <div class="p-bars">${scoreBars(rec.totals)}</div>
    ${zeroNote}

    <div class="p-sec">
      <h4>我的星图</h4>
      <p>${rec.eventIds.size
        ? `点亮了 <b class="mono">${rec.eventIds.size}</b> 颗，整幅星图共 ${events.length} 颗。左边星图上亮的那些就是。`
        : `一颗都还没有。整幅星图共 ${events.length} 颗，目前全部由 AI 起草、还没有人认领。`}</p>
      <div class="p-ledger">${ledgerRows(rec.ledger, '还没有可计分的条目。')}</div>
    </div>
    ${works}
    <div class="p-sec">
      <h4>怎么算分</h4>
      <p>补一条有效出处 20 分，纠一个错 30 分，新增一条 10 分——补证据比堆数据值钱。
      经 AI 预审直发、没过人眼的，新增只算 3 分。</p>
    </div>`;
}

/** 恢复码的输入行。就地展开，不弹窗——弹窗会盖住他正要对照的数字 */
function restoreForm() {
  return `<div class="obs-restore">
      <input id="obs-code" class="obs-input mono" placeholder="XXXX-XXXX" maxlength="9"
             autocomplete="off" spellcheck="false" aria-label="恢复码" />
      <button class="p-mini" data-act="obs-apply">接回</button>
      <button class="p-mini" data-act="obs-cancel">取消</button>
    </div>
    <div id="obs-hint" class="obs-hint" role="status"></div>`;
}

function setMeHint(msg) {
  const box = $('obs-hint');
  if (box) box.textContent = msg;
}

function renderMe() {
  const s = store.stats(events.length);
  const readIds = store.readIds();
  const favIds = store.favorites();
  const me = auth.user;
  // 登录的 GitHub 账号可能已经在贡献者注册表里，能对上就给出个人主页入口
  const mine = me
    ? people.list.find((p) => p.github && p.github.toLowerCase() === String(me.login).toLowerCase())
    : null;
  const own = drafts.items();
  const obs = observer.get();

  /**
   * 积分分两段算，绝不混成一个数：
   *   待入账 = 本机草稿按定价表预估，只有自己看得见，随时可能被删；
   *   已入册 = 公共库里 credits 署了这个 id 的，合并进库才有。
   * 加起来是「这份身份一共做了多少事」，标在括号里的是构成。
   */
  const local = personRecord(own.map(draftToEvent), observer.id || '__none__');
  const booked = obs ? personRecord(events, observer.id) : null;
  const onBook = obs ? people.byId.get(observer.id) : null;
  const totals = Object.keys(PRICING).reduce((acc, r) => {
    acc[r] = (local.totals[r] || 0) + (booked?.totals[r] || 0);
    return acc;
  }, {});
  const score = local.score + (booked?.score || 0);

  cv.setHighlight(readIds.length ? readIds : null);
  dirty = true;

  const favs = favIds.map((id) => events.find((e) => e.id === id)).filter(Boolean);
  const last = store.data.lastRead
    ? events.find((e) => e.id === store.data.lastRead) || null
    : null;

  const ownRows = own.map((d) => {
    const m = regionMeta(d.region);
    const meta = [
      d.year != null ? `${d.year}` : '年份未填',
      m.short,
      d.images?.length ? `${d.images.length} 图` : '',
      d.url ? '有出处' : '缺出处',
    ].filter(Boolean).join(' · ');
    return `<button class="p-own" data-own="${esc(d.id)}">
        <span class="p-own-shot">${d.images?.[0]
          ? `<img src="${d.images[0]}" alt="" loading="lazy" />`
          : '<i aria-hidden="true">✦</i>'}</span>
        <span class="p-own-body">
          <span class="p-own-t">${esc(d.title)}</span>
          <span class="p-own-m">${esc(meta)}</span>
        </span>
        <span class="p-own-tag">本机草稿</span>
      </button>`;
  }).join('');

  el.panelBody.innerHTML = `
    <div class="p-kicker">我的 · 观测者</div>
    <input id="me-name" class="me-name" value="${esc(drafts.name || observer.name)}" placeholder="起个昵称"
           maxlength="24" aria-label="我的昵称" />
    <div class="p-sub">
      ${me ? `<a href="https://github.com/${esc(me.login)}" target="_blank" rel="noopener">@${esc(me.login)}</a> · ` : ''}
      提交与收藏都在本机，不上传${mine ? ` · <a href="#/u/${esc(mine.id)}">在册贡献者</a>` : ''}
    </div>

    <div class="p-stats">
      <div class="p-stat"><b>${own.length}</b><i>提交</i></div>
      <div class="p-stat"><b>${s.favorites}</b><i>收藏</i></div>
      <div class="p-stat"><b>${s.read}</b><i>读过</i></div>
    </div>

    <div class="p-sec">
      <h4>积分${onBook ? ' · 已在册' : ''}</h4>
      <div class="p-score">
        <span class="p-score-n">${score}</span>
        <span class="p-score-u">分</span>
        <span class="p-score-cap">待入账 ${local.score}${booked?.score ? ` · 已入册 ${booked.score}` : ''}</span>
      </div>
      <div class="p-bars">${scoreBars(totals)}</div>
      <p class="p-note">每条按最低档预估：新增 10 分、补出处 20 分。合并进公共库、写进 credits 之后，才算入册。</p>
      ${onBook ? `<a class="p-mini" href="#/u/${esc(onBook.id)}">看公开主页</a>` : ''}
    </div>

    <div class="p-sec">
      <h4>观测者身份</h4>
      ${obs
        ? `<div class="obs-row">
             <span class="obs-code mono">${esc(formatCode(obs.code))}</span>
             <button class="p-mini" data-act="obs-copy">复制</button>
             <button class="p-mini" data-act="obs-restore">换设备</button>
           </div>
           <p class="p-note">这串码就是身份本身。抄在纸上或备忘录里，换电脑、换浏览器输进去，<b>已经入册的分</b>就跟着回来。草稿只在这台设备上，不走。</p>
           ${meRestoreMode ? restoreForm() : ''}`
        : `<p>还没有。填个昵称、提交一条，就会自动生成一串恢复码——不用注册，不用邮箱，不用 GitHub。已经存下的草稿会在有了身份之后一并开始计分。</p>
           ${meRestoreMode
             ? restoreForm()
             : '<button class="p-act" data-act="obs-restore">我有恢复码</button>'}`}
    </div>

    <div class="p-sec">
      <h4>我的提交（${own.length}）</h4>
      ${own.length
        ? `<div class="p-owns">${ownRows}</div>`
        : `<div class="p-empty">还没有。右下角「参与」，填几个空就能存一条，图可以一起放。</div>`}
      <button class="p-act" data-act="join">＋ 再加一条</button>
    </div>

    ${last ? `<div class="p-sec">
        <h4>上次读到</h4>
        <div class="p-ledger">
          <button class="p-row" data-ev="${esc(last.slug)}">
            <span class="p-row-tag">续读</span>
            <span class="p-row-name">${esc(last._title)}</span>
            <span class="p-row-meta">${esc(fmtYear(evRange(last).point))}</span>
          </button>
        </div>
      </div>` : ''}

    <div class="p-sec">
      <h4>收藏（${favs.length}）</h4>
      <div class="p-ledger">${favs.length
        ? favs.map((ev) => `<button class="p-row" data-ev="${esc(ev.slug)}">
            <span class="p-row-tag" style="color:var(--brass)">★</span>
            <span class="p-row-name">${esc(ev._title)}</span>
            <span class="p-row-meta">${esc(fmtYear(evRange(ev).point))}</span>
          </button>`).join('')
        : '<div class="p-empty">还没有收藏。点开任意一颗星，下面有「收进我的观测台」。</div>'}</div>
    </div>

    <div class="p-sec">
      <h4>${me ? '账号与同步' : '这台设备'}</h4>
      ${me
        ? `<p>收藏跟着账号走——换设备、换浏览器，登记一下都还在。
             这台设备第 <b class="mono">${s.visits}</b> 次打开${store.data.firstSeen ? `，第一次是 ${esc(store.data.firstSeen)}` : ''}。</p>
           <button class="p-act" data-act="signout">退出登录</button>`
        : `<p>第 <b class="mono">${s.visits}</b> 次打开${store.data.firstSeen ? `，第一次是 ${esc(store.data.firstSeen)}` : ''}。
             ${auth.configured
               ? '提交和收藏只在这台设备上。想换设备也在，才需要登记。'
               : '不需要账号：提交和收藏都存在这台设备上，不上传，换设备不会跟过去。'}</p>
           ${auth.configured
             ? '<button class="p-act" data-act="gate">登记（可选，用 GitHub）</button>'
             : ''}
           <button class="p-act" data-act="clear">清空收藏与阅读记录</button>`}
    </div>

    <p class="j-fine">数据 CC BY-SA 4.0 · 代码 AGPL-3.0 · 永久免费，不投广告，不卖数据。</p>`;
}

function renderCrew() {
  cv.setHighlight(null);
  dirty = true;

  const board = leaderboard(events, people.humans);

  const rows = board.map((b) => {
    const roles = (b.person.roles || []).join(' · ');
    const sub = [roles, b.eventIds.size ? `${b.eventIds.size} 条` : '尚无条目'].filter(Boolean).join(' · ');
    return `<button class="p-crew-row" data-person="${esc(b.person.id)}">
        <span>
          <span class="p-crew-n">${esc(b.person.name)}</span>
          <div class="p-crew-r">${esc(sub)}</div>
        </span>
        <span class="p-crew-s">${b.score}</span>
      </button>`;
  }).join('');

  el.panelBody.innerHTML = `
    <div class="p-kicker">贡献者名录 · Contributors</div>
    <h3 class="p-name">${board.length} 人</h3>
    <div class="p-sub">在册 ${events.length} 条 · 按积分排序</div>

    <div class="p-sec">
      <div class="p-crew">${rows}</div>
    </div>

    <div class="p-sec">
      <h4>这份名单为什么这么短</h4>
      <p>现有 ${events.length} 条全部由 AI 起草，出处还没逐条核实，所以一条都不计分——
      计分要有人认领。这个位置空着，是在等第一个来补出处的人。</p>
      <p style="margin-top:10px">名单不排总榜，按季度重排，冷门分区单独列。理由见
      <a href="https://github.com/LINLIN701/history-galaxy/blob/main/docs/03-%E8%B4%A1%E7%8C%AE%E4%B8%8E%E5%AE%A1%E6%A0%B8%E8%A7%84%E5%88%99.md"
         target="_blank" rel="noopener" style="color:var(--brass)">docs/03</a>。</p>
    </div>`;
}

/* ---------- 参与：一个悬浮窗 ---------- */

/**
 * 为什么是悬浮窗，不是一页面说明：
 * 参与动作只有「填几个字段」这一件事。之前那版把三条路径写成一页长文，
 * 想动手的人要先读完再找按钮——这是把作者的思路当成了用户的任务。
 *
 * 为什么不需要登录：国内读者多数没有 GitHub 账号，也未必打得开 github.com。
 * 所以提交先落在这台设备上，随时能改能删；要进公共库时再导出一段文本。
 * 代价是本机存储，界面上就如实写「本机草稿」，不冒充已收录。
 */
let composeKind = 'add';
let composeTab = 'add';
let composeImages = [];

function buildRegionOptions() {
  el.cRegion.innerHTML = REGIONS.map((r) => `<option value="${r.id}">${r.zh}</option>`).join('');
}

function setStatus(msg, kind = '') {
  el.cStatus.hidden = !msg;
  el.cStatus.textContent = msg || '';
  el.cStatus.className = `c-status ${kind}`;
}

function renderThumbs() {
  el.cThumbs.innerHTML = composeImages
    .map((src, i) => `<span class="c-thumb"><img src="${src}" alt="" /><button type="button" data-drop="${i}" title="去掉这张">✕</button></span>`)
    .join('');
  el.cImgAdd.hidden = composeImages.length >= MAX_IMAGES;
}

function setKind(kind) {
  // tab 有三个（加一条 / 补出处 / 纠错），表单只有两种布局：
  // 后两个都是「针对已有条目」，共用一套字段，但高亮要落在你点的那个上。
  composeTab = ['add', 'fix', 'fix2'].includes(kind) ? kind : 'add';
  composeKind = composeTab === 'add' ? 'add' : 'fix';
  for (const b of el.composeTabs.querySelectorAll('.ctab')) {
    b.classList.toggle('on', b.dataset.kind === composeTab);
  }
  el.compose.dataset.kind = composeKind;
  el.compose.querySelector('#compose-title').textContent = composeKind === 'add' ? '加一颗星' : '补出处 / 纠错';
}

function setEra(era) {
  composeEra = era === 'bc' ? 'bc' : 'ad';
  el.cEra.querySelectorAll('[data-era]').forEach((b) => {
    b.classList.toggle('on', b.dataset.era === composeEra);
  });
  el.cYear.placeholder = composeEra === 'bc' ? '1600' : '755';
  el.cYear.classList.remove('bad');
}

/* ---------- 分类 ---------- */

/** 九个分类直接由 CATEGORIES 长出来，不另写一份，免得哪天加了类这里还是旧的 */
function buildCatOptions() {
  el.cCats.innerHTML = CATEGORIES
    .map((c) => `<button type="button" class="cat" data-cat="${c.id}" aria-pressed="false">${esc(c.zh)}</button>`)
    .join('');
  syncCats();
}

function syncCats() {
  el.cCats.querySelectorAll('[data-cat]').forEach((b) => {
    const on = composeCats.includes(b.dataset.cat);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function toggleCat(id) {
  const i = composeCats.indexOf(id);
  if (i >= 0) composeCats.splice(i, 1);
  else if (composeCats.length >= 3) {
    setStatus('最多挑三个分类。挑得太杂等于没分类。', 'warn');
    return;
  } else composeCats.push(id);
  syncCats();
  el.cCats.classList.remove('bad');
}

function openCompose(kind = 'add') {
  if (panelMode) closePanel(false);
  // 抽屉与悬浮窗会互相遮挡，只留一个
  if (el.drawer.classList.contains('open')) closeDrawer(false);
  if (!el.cRegion.options.length) buildRegionOptions();
  if (!el.cCats.children.length) buildCatOptions();
  el.cName.value = drafts.name || '';
  setKind(kind);
  setStatus('');
  renderThumbs();
  el.compose.hidden = false;
  el.compose.setAttribute('aria-hidden', 'false');
  setTimeout(() => (composeKind === 'add' ? el.cTitle : el.cTarget).focus(), 30);
}

function closeCompose() {
  el.compose.hidden = true;
  el.compose.setAttribute('aria-hidden', 'true');
  // #/join 只是打开它的深链，关掉就别留在地址栏里，否则刷新又弹出来
  if (location.hash === '#/join') {
    history.replaceState(null, '', location.pathname + location.search);
  }
}

function resetCompose() {
  el.cTitle.value = '';
  el.cYear.value = '';
  setEra('ad');
  composeCats = [];
  if (el.cCats.children.length) syncCats();
  el.cTarget.value = '';
  el.cNote.value = '';
  el.cUrl.value = '';
  composeImages = [];
  renderThumbs();
}

/**
 * 表单 → 提交对象。字段少，不做校验框架，只拦真正会导致空条目的一种情况。
 *
 * 年份在界面上永远是正数 + 一个纪元开关，负号在这里才拼：
 * 存进 data/ 的仍然是 -1600 这种 ISO 8601 能用整数，界面不用露负号。
 */
function readCompose() {
  const isAdd = composeKind === 'add';
  const title = (isAdd ? el.cTitle.value : el.cTarget.value).trim();
  const digits = el.cYear.value.trim();
  const n = digits ? Number(digits) : null;
  let year = null;
  if (n != null && Number.isFinite(n)) year = composeEra === 'bc' ? -Math.abs(n) : Math.abs(n);
  return {
    kind: composeKind,
    title,
    year,
    era: composeEra,
    categories: composeCats.slice(),
    region: el.cRegion.value || 'ea',
    note: el.cNote.value.trim(),
    url: el.cUrl.value.trim(),
    name: el.cName.value.trim(),
    images: composeImages,
  };
}

function saveCompose() {
  const d = readCompose();
  if (!d.title) {
    setStatus(composeKind === 'add' ? '先写个标题' : '填一下是哪一条', 'warn');
    (composeKind === 'add' ? el.cTitle : el.cTarget).focus();
    return;
  }
  // 年份是必填：time.start.astronomical_year 是 schema 的必填整数，
  // 而且星图就是按它定位的——没有年份，这颗星不知道该放在哪一年。
  if (composeKind === 'add' && !el.cYear.value.trim()) {
    setStatus('填个年份。星图按年份定位，没年份这颗星没地方放。', 'warn');
    el.cYear.classList.add('bad');
    el.cYear.focus();
    return;
  }
  if (composeKind === 'add' && d.year === 0) {
    setStatus('没有公元 0 年。公元前 1 年之后直接就是公元 1 年。', 'warn');
    el.cYear.classList.add('bad');
    el.cYear.focus();
    return;
  }
  if (composeKind === 'add' && !d.categories.length) {
    setStatus('挑个分类，至少一个——星图底下那一排就是按它筛的。', 'warn');
    el.cCats.classList.add('bad');
    return;
  }
  // 身份要先落下再存草稿：草稿的 credits 挂在这个观测者 id 上，不挂就没有分
  const freshId = observer.adopt(d.name || drafts.name);
  if (!d.name && observer.name) d.name = observer.name;

  try {
    drafts.add(d);
  } catch (e) {
    setStatus(e.code === 'quota'
      ? '本机存不下了。去「我的」删几条旧的，或者少放一张图。'
      : '没存住，稍后再试一次。', 'warn');
    return;
  }
  resetCompose();
  refreshLocalStars();   // 立刻出现在星图上，不用刷新页面
  if (freshId) {
    // 第一次提交顺手建了身份：这串码是全站唯一要用户抄下来的东西，别让它一闪而过
    setStatus(`已存 · 你的恢复码 ${formatCode(observer.code)}，抄下来就能换设备接着算分`, 'ok');
    setTimeout(closeCompose, 7000);
  } else {
    setStatus('已加入星图（只有这台设备看得到）· 还没进公共库，点右边的星能看到「本机草稿」标记。', 'ok');
    setTimeout(closeCompose, 1400);
  }
  if (panelMode === 'me') renderMe();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

async function exportCompose() {
  const d = readCompose();
  if (!d.title) {
    setStatus('先写个标题再导出', 'warn');
    return;
  }
  const ok = await copyText(toIssueText(d, d.name || drafts.name, observer.id));
  setStatus(ok
    ? '已复制 · 贴到仓库的 issue 或 PR 里就能进公共库（图片要单独附）'
    : '复制没成功，检查一下浏览器的剪贴板权限', ok ? 'ok' : 'warn');
}

/**
 * 复制成一段 JSON，发给维护者。
 *
 * 和「复制成提交文本」的分工：那段是给人读的、要贴进 issue；这段是给机器读的，
 * 图片连 dataURL 一起带走，观测者 id 也在里面——维护者粘进审核台，
 * 就能连图带署名一起处理，不用来回问「图在哪」「这是谁」。
 */
async function copyData() {
  const d = readCompose();
  if (!d.title) {
    setStatus('先写个标题', 'warn');
    return;
  }
  observer.adopt(d.name || drafts.name);
  const t = new Date();
  const at = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const payload = [{
    title: d.title,
    year: d.year,
    region: d.region,
    note: d.note,
    url: d.url,
    name: d.name || observer.name,
    obs: observer.id,
    kind: d.kind,
    at,
    images: d.images,
  }];
  const ok = await copyText(JSON.stringify(payload, null, 1));
  setStatus(ok
    ? (observer.id
      ? '已复制 · 发给维护者，图片和署名都在里面'
      : '已复制 · 但没填昵称，这条记不到任何人的分')
    : '复制没成功，检查一下浏览器的剪贴板权限', ok ? 'ok' : 'warn');
}

/* ---------- 路由 ---------- */

function route(hash, push) {
  let m;
  if ((m = hash.match(/#\/u\/([\w-]+)/))) return openPanel('person', m[1], push);
  if (hash === '#/me') return openPanel('me', null, push);
  if (hash === '#/crew') return openPanel('crew', null, push);
  if (hash === '#/join') { closePanel(false); return openCompose(); }
  if (hash.startsWith('#/login')) return openGate(hash.split('error=')[1]);
  // 深链到某一颗星时不要清掉 hash，否则刷新会丢
  if (hash.startsWith('#/e/')) { closePanel(false); return; }
  closePanel(true);
}

/* ---------- 工具 ---------- */

function dist(touches) {
  const [a, b] = touches;
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function shortUrl(u) {
  try { return new URL(u).hostname + '…'; } catch { return u; }
}

/* ---------- 启动 ---------- */

async function boot() {
  cv = new CanvasView(el.canvas);
  buildLegend();
  buildPills();
  bindInput();

  // 窄屏默认收起星表，把宽度让给星图
  if (window.innerWidth <= 900) {
    el.side.classList.add('collapsed');
    el.sideOpen.hidden = false;
  }

  try {
    const { events: list, failed } = await loadAll('../data');
    if (!list.length) throw new Error('没有读到任何事件数据');
    events = [...list, ...localDraftEvents()];
    cv.setEvents(events);
    // 一条 published 都没有，就别让界面看起来像「已发布 48 条」。
    // 等第一批出处补完、状态转成 published，这行提示自己会消失。
    const published = events.filter((e) => e.status === 'published').length;
    if (!published) {
      el.demoNote.hidden = false;
      el.demoNote.textContent =
        `演示数据 · ${events.length} 条全为 draft\n出处待补，未经逐条核实`;
    }
    if (failed.length) console.warn('部分专题加载失败：', failed);
  } catch (err) {
    el.loading.classList.add('hide');
    el.error.hidden = false;
    // 线上失败多半是 CDN 抖动或缓存里混了两代资源，提示「重试」才有用；
    // 只有 file:// 打开时才需要教人起本地服务器。
    el.error.innerHTML = location.protocol === 'file:'
      ? `数据读取失败：${esc(err.message)}<br><br>
      你是直接双击打开的 HTML，浏览器会阻止读取本地 JSON。请用本地服务器打开：<br>
      <code>cd 历史银河 &amp;&amp; python -m http.server 8080</code><br>
      然后访问 <code>http://localhost:8080/web/</code>`
      : `数据读取失败：${esc(err.message)}<br><br>
      多半是网络或 CDN 的边缘节点还在同步。刷新一次通常就好了；<br>
      如果反复失败，点这里绕开缓存重开：
      <a href="${location.pathname}?t=${Date.now()}">重新加载</a>`;
    return;
  }

  // 注册表读不到不该让整站瘫掉：星图是主体，署名是附加层
  try {
    people = await loadPeople('../data');
  } catch (e) {
    console.warn('贡献者注册表未加载，署名与名录将不可用：', e);
  }

  el.loading.classList.add('hide');
  setTimeout(() => { el.loading.style.display = 'none'; }, 480);

  store.visit();
  store.onChange(() => { if (panelMode === 'me') renderMe(); });

  updateAccount();

  // OAuth 回来时落在 #/auth?token=…，先把 token 接住再清地址栏，
  // 免得它留在浏览历史里被复制出去。
  const tk = location.hash.match(/^#\/auth\?token=([0-9a-f]{64})$/i);
  let fromAuth = false;

  if (tk) {
    fromAuth = true;
    history.replaceState(null, '', `${location.pathname}#/me`);
    const ok = await auth.acceptToken(tk[1]);
    updateAccount();
    if (ok) {
      await mergeFavs();
      openPanel('me');
    } else {
      openGate('这次登记没有完成——可能是授权被取消，或者链接过期了。再试一次。');
    }
  } else {
    // 首屏验一次会话。失败就静默降级成访客，不打断浏览。
    auth.restore().then((u) => {
      updateAccount();
      if (u) mergeFavs().then(() => { if (panelMode === 'me') renderMe(); });
    });
  }

  if (!fromAuth) {
    // 深链：#/e/<slug> —— 首屏直接落位，不做动画（避免加载时整屏飞动）
    const m = location.hash.match(/#\/e\/([\w-]+)/);
    if (m) {
      const ev = findEvent(events, m[1]);
      if (ev) {
        const u = yearToU(plotYear(ev));
        const prec = ev.time.start.precision;
        const days = prec === 'DAY' ? 1 : prec === 'MONTH' ? 30 : 3650;
        view.us = Math.min(1, Math.max(U_MIN, solveSpan(u, days)));
        view.uc = clampUc(u, view.us);
        if (prec !== 'DAY') openDrawer(ev);
      }
    } else if (location.hash.startsWith('#/login')) {
      openGate(location.hash.split('error=')[1]);
    } else if (/^#\/(u\/[\w-]+|me|crew|join)$/.test(location.hash)) {
      route(location.hash, false);
    }
  }

  window.addEventListener('hashchange', () => route(location.hash, false));

  dirty = true;
  requestAnimationFrame(loop);

  // 入场编排：扫描线从「现在」缓缓落到视野中心，把「横切同一时刻」演一遍
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  cv.scanTarget = cv.plot.y + cv.plot.h / 2;
  if (calm) {
    cv.scanCurrent = cv.scanTarget;
  } else {
    cv.scanCurrent = cv.plot.y + 2;
    cv.scanEase = 0.045;
    setTimeout(() => { cv.scanEase = 0.24; }, 2800);
  }
}

boot();
