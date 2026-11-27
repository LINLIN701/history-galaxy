/**
 * app.js — 状态、交互、UI
 */

import {
  yearToU, uToYear, spanInDays, solveSpan, snapSpan, U_MIN,
  fmtYear, fmtPrecise, evRange,
} from './time.js?v=8';
import { loadAll, findEvent, CATEGORIES, REGIONS, regionMeta, catLabel } from './data.js?v=8';
import { CanvasView } from './canvas.js?v=8';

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
};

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

  bits.push(`<div class="d-section"><h4>记录</h4>
      <div class="d-raw" style="margin:0">
        编号 <span class="mono">${ev.id}</span>　·　${esc(ev._topic)}<br>
        ${ev.provenance?.ai_model ? '起草：' + esc(ev.provenance.ai_model) : '起草：人工'}
      </div>
    </div>`);

  el.drawerBody.innerHTML = bits.join('');
  el.drawerBody.scrollTop = 0;
  el.drawer.classList.add('open');
  el.drawer.setAttribute('aria-hidden', 'false');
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
    if (e.key === 'Escape') { closeDrawer(); el.daily.hidden = true; }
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

  el.loading.classList.add('hide');
  setTimeout(() => { el.loading.style.display = 'none'; }, 480);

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
  }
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
