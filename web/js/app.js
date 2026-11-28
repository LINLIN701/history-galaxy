/**
 * app.js — 状态、交互、UI
 */

import {
  yearToU, uToYear, spanInDays, solveSpan, snapSpan, U_MIN,
  fmtYear, fmtPrecise, evRange,
} from './time.js?v=12';
import { loadAll, findEvent, CATEGORIES, REGIONS, regionMeta, catLabel } from './data.js?v=12';
import { CanvasView } from './canvas.js?v=12';
import { loadPeople, personRecord, leaderboard, PRICING, ROLE_LABEL } from './people.js?v=12';
import { store } from './store.js?v=12';
import { auth } from './auth.js?v=12';

const $ = (id) => document.getElementById(id);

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
  loading: $('loading'),
  error: $('error'),
  hint: $('hint'),
  side: $('side'),
  sideList: $('side-list'),
  sideCount: $('side-count'),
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
};

let people = { list: [], byId: new Map(), humans: [] };
let panelMode = null;   // 'person' | 'me' | 'crew'

let events = [];
let cv = null;
let view = { uc: 0.5, us: 1 };
let anim = null;
let activeCat = null;      // null = 全部
let dirty = true;
let currentDaily = null;
let dailyDismissed = false;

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
  const point = evRange(ev).point;
  const u = yearToU(point);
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
  flyToEvent(ev);
  setSelected(ev.id);
  if (ev.time.start.precision === 'DAY') return;
  setTimeout(() => openDrawer(ev), delay);
}

/* ---------- 过滤 ---------- */

function visible(ev) {
  if (activeCat && !ev.categories.includes(activeCat)) return false;
  const days = spanInDays(view.uc, view.us);
  if (days < 30 && ev.time.start.precision !== 'DAY') return false;
  return true;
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
  const n = events.filter(visible).length;
  el.statCount.textContent = `${n} / ${events.length} 条`;
  el.statSpan.textContent = `${fmtYear(from)} — ${fmtYear(to)}`;
}

/* ---------- 左侧星表 ---------- */

let sideSig = '';
let selectedId = null;

function inView(ev) {
  const u = yearToU(evRange(ev).point);
  return u >= view.uc - view.us / 2 && u <= view.uc + view.us / 2;
}

function centuryLabel(year) {
  const y = Math.floor(year);
  if (y >= 0) return `${Math.max(1, Math.ceil((y + 1) / 100))} 世纪`;
  const bc = 1 - y;
  return `前 ${Math.ceil(bc / 100)} 世纪`;
}

function renderSide() {
  const list = events.filter((e) => visible(e) && inView(e))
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
  const label = fmtYear(cv.scanYear());
  if (el.scanYear.textContent !== label) el.scanYear.textContent = label;
}

/* ---------- 每日一星 ---------- */

function dayEventsInView() {
  const from = uToYear(view.uc - view.us / 2);
  const to = uToYear(view.uc + view.us / 2);
  return events
    .filter((e) => e.time.start.precision === 'DAY')
    .filter((e) => {
      const y = e.time.start.astronomical_year;
      return y >= Math.floor(from) - 1 && y <= Math.ceil(to) + 1;
    })
    .sort((a, b) => a.time.start.astronomical_year - b.time.start.astronomical_year);
}

function updateDaily() {
  const days = spanInDays(view.uc, view.us);
  if (days > 7) {
    dailyDismissed = false;
    if (currentDaily) { el.daily.hidden = true; currentDaily = null; }
    return;
  }
  if (dailyDismissed) return;
  const list = dayEventsInView();
  if (list.length !== 1) {
    if (currentDaily) { el.daily.hidden = true; currentDaily = null; }
    return;
  }
  const ev = list[0];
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
  dailyDismissed = false;
  el.daily.hidden = true;
  currentDaily = null;
  const u = yearToU(evRange(next).point);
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
  bits.push(`<div class="d-kicker">
      <span class="d-dot" style="background:${meta.color};box-shadow:0 0 8px ${meta.color}"></span>
      ${meta.zh} · ${kindLabel(ev.kind)}
    </div>`);
  bits.push(`<h2 class="d-title">${esc(ev._title)}</h2>`);
  bits.push(`<div class="d-year">${esc(fmtPrecise(start))}${end ? ' – ' + esc(fmtPrecise(end)) : ''}</div>`);

  const unc = r.to - r.from;
  const rawLine = start.raw ? `原始纪年：${esc(start.raw)}` : '原始纪年：未记录';
  const uncLine = unc > 0 ? `　·　断代误差 ±${Math.round(unc)} 年` : '';
  bits.push(`<div class="d-raw">${rawLine}${uncLine}</div>`);

  if (ev._summary) bits.push(`<p class="d-summary">${esc(ev._summary)}</p>`);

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
    bits.push(`<div class="d-empty">还没有出处。按本项目的规矩，这条不满足发布条件，目前是一颗待点亮的暗星。</div>`);
  } else {
    for (const c of claims) {
      const st = typeof c.statement === 'string' ? c.statement : c.statement?.zh || '';
      const url = c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(shortUrl(c.url))}</a>` : '无链接';
      bits.push(`<div class="d-claim">${esc(st)}<br><span style="color:var(--dim2);font-size:11px">${esc(c.source_type)} · ${esc(c.license || '许可未记')} · </span>${url}</div>`);
    }
  }
  bits.push('</div>');

  // 署名：一颗星上能看见是谁做的，这是贡献墙的承诺（docs/03 §6）
  const credits = ev.credits || [];
  const creditHtml = credits.length
    ? credits.map((c) => {
        const p = people.byId.get(c.by);
        const nm = p ? p.name : c.by;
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

  el.drawerBody.innerHTML = bits.join('');
  el.drawerBody.scrollTop = 0;
  el.drawer.classList.add('open');
  el.drawer.setAttribute('aria-hidden', 'false');
  store.markRead(ev.id);
  history.replaceState(null, '', `#/e/${ev.slug}`);
}

function closeDrawer() {
  el.drawer.classList.remove('open');
  el.drawer.setAttribute('aria-hidden', 'true');
  history.replaceState(null, '', location.pathname + location.search);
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
    if (document.activeElement === el.search) return;
    if (e.key === 'ArrowDown') { panByPx(-60); e.preventDefault(); }
    if (e.key === 'ArrowUp') { panByPx(60); e.preventDefault(); }
    if (e.key === '+' || e.key === '=') zoomAt(cv.plot.y + cv.plot.h / 2, 0.8);
    if (e.key === '-') zoomAt(cv.plot.y + cv.plot.h / 2, 1.25);
    if (e.key === 'Escape') {
      if (!el.gate.hidden) closeGate();
      else if (panelMode) closePanel();
      else closeDrawer();
      el.daily.hidden = true;
    }
    if (e.key === 'm' || e.key === 'M') {
      panelMode === 'me' ? closePanel() : openPanel('me');
    }
    if (e.key === '[') { el.sideOpen.hidden ? el.sideToggle.click() : el.sideOpen.click(); }
  });

  $('zoom-in').onclick = () => zoomAt(cv.plot.y + cv.plot.h / 2, 0.78);
  $('zoom-out').onclick = () => zoomAt(cv.plot.y + cv.plot.h / 2, 1.28);
  $('zoom-reset').onclick = () => animateTo(0.5, 1, 700);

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

  el.panelBody.addEventListener('click', (e) => {
    const person = e.target.closest('[data-person]');
    if (person) { openPanel('person', person.dataset.person); return; }

    const row = e.target.closest('[data-ev]');
    if (row) {
      const ev = findEvent(events, row.dataset.ev);
      if (ev) selectEvent(ev);
      return;
    }

    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'crew') { openPanel('crew'); return; }
    if (act.dataset.act === 'gate') { openGate(); return; }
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
  });
  el.search.addEventListener('input', onSearchInput);
  el.search.addEventListener('blur', () => setTimeout(closeResults, 160));
  el.dailyPrev.onclick = () => gotoDay(-1);
  el.dailyNext.onclick = () => gotoDay(1);

  // 点背景关闭「每日一星」
  el.daily.addEventListener('click', (e) => {
    if (e.target === el.daily) {
      el.daily.hidden = true;
      dailyDismissed = true;
    }
  });

  window.addEventListener('resize', () => { cv.resize(); dirty = true; });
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
function openPanel(mode, key = null, push = true) {
  panelMode = mode;
  el.panel.classList.add('open');
  el.panel.setAttribute('aria-hidden', 'false');
  el.navMe.classList.toggle('on', mode === 'me');
  el.navCrew.classList.toggle('on', mode === 'crew' || mode === 'person');

  // 星表让位。面板盖在星表上会两层抽屉打架
  if (!el.side.classList.contains('collapsed')) {
    el.side.classList.add('collapsed');
    el.sideOpen.hidden = false;
    setTimeout(() => { cv.resize(); dirty = true; }, 240);
  }

  renderPanel(key);

  if (push) {
    const h = mode === 'person' ? `#/u/${key}` : mode === 'me' ? '#/me' : '#/crew';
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

function renderMe() {
  const s = store.stats(events.length);
  const readIds = store.readIds();
  const favIds = store.favorites();
  const me = auth.user;
  // 登录的 GitHub 账号可能已经在贡献者注册表里，能对上就给出个人主页入口
  const mine = me
    ? people.list.find((p) => p.github && p.github.toLowerCase() === String(me.login).toLowerCase())
    : null;

  cv.setHighlight(readIds.length ? readIds : null);
  dirty = true;

  const favs = favIds.map((id) => events.find((e) => e.id === id)).filter(Boolean);
  const last = store.data.lastRead
    ? events.find((e) => e.id === store.data.lastRead) || null
    : null;

  el.panelBody.innerHTML = `
    <div class="p-kicker">我的观测台 · Observatory</div>
    ${me
      ? `<h3 class="p-name">${esc(me.name || me.login)}</h3>
         <div class="p-sub">
           <a href="https://github.com/${esc(me.login)}" target="_blank" rel="noopener">@${esc(me.login)}</a>
           ${mine ? ` · <a href="#/u/${esc(mine.id)}">在册贡献者</a>` : ' · 尚未在册'}
           ${me.joined ? `<br>${esc(String(me.joined).slice(0, 10))} 登记` : ''}
         </div>`
      : `<h3 class="p-name">尚未署名的人</h3>
         <div class="p-sub">存在这台设备上，不上传、不需要登录</div>`}

    <div class="p-stats">
      <div class="p-stat"><b>${s.favorites}</b><i>收藏</i></div>
      <div class="p-stat"><b>${s.read}</b><i>读过</i></div>
      <div class="p-stat"><b>${s.coverage}%</b><i>覆盖</i></div>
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
        ? `<p>收藏已经跟着账号走——换设备、换浏览器，登记一下都还在。
             这台设备第 <b class="mono">${s.visits}</b> 次打开${store.data.firstSeen ? `，第一次是 ${esc(store.data.firstSeen)}` : ''}。</p>
           <button class="p-act" data-act="signout">退出登录</button>`
        : `<p>第 <b class="mono">${s.visits}</b> 次打开${store.data.firstSeen ? `，第一次是 ${esc(store.data.firstSeen)}` : ''}。
             记录只在这台设备上，换设备不会跟过去。</p>
           ${auth.configured
             ? '<button class="p-act" data-act="gate">登记，让收藏跟着走</button>'
             : '<p class="p-empty">登录服务尚未启用，本机记录照常可用。</p>'}
           <button class="p-act" data-act="clear">清空本机记录</button>`}
    </div>

    <div class="p-sec">
      <h4>想留下点东西？</h4>
      <p>观测台只是读。要让自己的名字出现在星上，得去提交条目或补出处——
      每一条被采纳的贡献都会永久署在对应的星上。</p>
      <button class="p-act" data-act="crew">看看现在有谁</button>
    </div>`;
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

/* ---------- 路由 ---------- */

function route(hash, push) {
  let m;
  if ((m = hash.match(/#\/u\/([\w-]+)/))) return openPanel('person', m[1], push);
  if (hash === '#/me') return openPanel('me', null, push);
  if (hash === '#/crew') return openPanel('crew', null, push);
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
    events = list;
    cv.setEvents(events);
    if (failed.length) console.warn('部分专题加载失败：', failed);
  } catch (err) {
    el.loading.classList.add('hide');
    el.error.hidden = false;
    el.error.innerHTML = `数据读取失败：${esc(err.message)}<br><br>
      如果你是本机直接双击打开的文件，浏览器会阻止读取本地 JSON。请用本地服务器打开：<br>
      <code>cd 历史银河 &amp;&amp; python -m http.server 8080</code><br>
      然后访问 <code>http://localhost:8080/web/</code>`;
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
        const u = yearToU(evRange(ev).point);
        const prec = ev.time.start.precision;
        const days = prec === 'DAY' ? 1 : prec === 'MONTH' ? 30 : 3650;
        view.us = Math.min(1, Math.max(U_MIN, solveSpan(u, days)));
        view.uc = clampUc(u, view.us);
        if (prec !== 'DAY') openDrawer(ev);
      }
    } else if (location.hash.startsWith('#/login')) {
      openGate(location.hash.split('error=')[1]);
    } else if (/^#\/(u\/[\w-]+|me|crew)$/.test(location.hash)) {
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
