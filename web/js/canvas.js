/**
 * canvas.js — 星空画布
 *
 * 只负责「画」和「命中测试」。状态与交互在 app.js。
 */

import {
  yearToU, uToYear, spanInDays, evRange, fmtYear, NOW,
} from './time.js';
import { REGIONS, regionMeta } from './data.js';

const TOP_PAD = 46;      // 列标题占位
const BOTTOM_PAD = 62;   // 底部胶囊栏占位
const AXIS_W = 46;       // 左侧年份轴占位

export class CanvasView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.events = [];
    this.filter = () => true;
    this.uc = 0.5;
    this.us = 1;
    this.hits = [];
    this.hover = null;
    this.bgStars = makeStars(420);
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(320, rect.width);
    this.h = Math.max(320, rect.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.plot = {
      x: AXIS_W,
      y: TOP_PAD,
      w: this.w - AXIS_W,
      h: this.h - TOP_PAD - BOTTOM_PAD,
    };
  }

  setEvents(events) { this.events = events; }
  setFilter(fn) { this.filter = fn; }
  setView(uc, us) { this.uc = uc; this.us = us; }

  /** u → 屏幕 y */
  uToY(u) {
    const { y, h } = this.plot;
    const top = this.uc - this.us / 2;
    return y + ((u - top) / this.us) * h;
  }

  /** 屏幕 y → u */
  yToU(y) {
    const { y: py, h } = this.plot;
    const top = this.uc - this.us / 2;
    return top + ((y - py) / h) * this.us;
  }

  colX(i) {
    const { x, w } = this.plot;
    const cw = w / REGIONS.length;
    return { x: x + cw * i, w: cw, cx: x + cw * (i + 0.5) };
  }

  /** 当前每像素对应多少年（用于决定点的大小与标签密度） */
  yearsPerPx() {
    const a = uToYear(this.uc - this.us / 2);
    const b = uToYear(this.uc + this.us / 2);
    return Math.abs(b - a) / this.plot.h;
  }

  draw() {
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);

    this.drawSky();
    this.drawColumns();
    this.drawTicks();
    this.drawClusterGlow();
    this.drawFocus();
    this.drawEvents();
    this.drawLabels();
    this.drawHover();
  }

  /* ---------- 背景 ---------- */

  drawSky() {
    const { ctx, w, h } = this;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#060a14');
    g.addColorStop(0.5, '#04070f');
    g.addColorStop(1, '#02040a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // 静态星尘，随视图轻微视差
    const shift = (this.uc * 400) % 400;
    for (const s of this.bgStars) {
      const y = ((s.y + shift) % h);
      ctx.globalAlpha = s.a * 0.5;
      ctx.fillStyle = '#cfe3ff';
      ctx.fillRect(s.x * w, y, s.s, s.s);
    }
    ctx.globalAlpha = 1;
  }

  drawColumns() {
    const { ctx } = this;
    const { y, h } = this.plot;

    REGIONS.forEach((r, i) => {
      const c = this.colX(i);
      const g = ctx.createLinearGradient(c.x, 0, c.x + c.w, 0);
      g.addColorStop(0, hexA(r.color, 0.0));
      g.addColorStop(0.5, hexA(r.color, 0.05));
      g.addColorStop(1, hexA(r.color, 0.0));
      ctx.fillStyle = g;
      ctx.fillRect(c.x, y, c.w, h);

      if (i > 0) {
        ctx.strokeStyle = 'rgba(130,165,215,0.16)';
        ctx.beginPath();
        ctx.moveTo(c.x, y);
        ctx.lineTo(c.x, y + h);
        ctx.stroke();
      }

      // 列标题：中文名 + 下划线。列太窄就用短名，否则七个名字会挤在一起
      const narrow = c.w < 82;
      const name = narrow ? (r.short || r.zh) : r.zh;
      const fs = narrow ? 10.5 : 12.5;
      ctx.font = `600 ${fs}px ui-sans-serif, "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = hexA(r.color, 0.95);
      ctx.fillText(name, c.cx, narrow ? 24 : 22);

      const nameW = ctx.measureText(name).width;
      ctx.fillStyle = hexA(r.color, 0.9);
      ctx.fillRect(c.cx - nameW / 2, narrow ? 31 : 31, nameW, 1.5);

      // 左右各一个小标记，让列头有“框”的感觉
      ctx.globalAlpha = 0.35;
      ctx.fillRect(c.x + 6, 22, 4, 1);
      ctx.fillRect(c.x + c.w - 10, 22, 4, 1);
      ctx.globalAlpha = 1;
      ctx.textBaseline = 'alphabetic';
    });

    // 顶部「现在」线
    ctx.strokeStyle = 'rgba(160,200,255,0.25)';
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(this.plot.x, y);
    ctx.lineTo(this.plot.x + this.plot.w, y);
    ctx.stroke();
    ctx.setLineDash([]);

    // 「现在」标记
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(160,200,255,0.55)';
    ctx.fillText(this.plot.x < 70 ? '现在' : '现在 ' + NOW, this.plot.x - 8, y - 9);
    ctx.textBaseline = 'alphabetic';
  }

  /* ---------- 刻度 ---------- */

  drawTicks() {
    const { ctx } = this;
    const step = niceStep(this.yearsPerPx() * 62);
    const yTop = uToYear(this.uc - this.us / 2);   // 屏幕顶部：较晚的年份
    const yBot = uToYear(this.uc + this.us / 2);   // 屏幕底部：较早的年份

    // 纵轴
    ctx.strokeStyle = 'rgba(120,155,205,0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.plot.x - 0.5, this.plot.y);
    ctx.lineTo(this.plot.x - 0.5, this.plot.y + this.plot.h);
    ctx.stroke();

    ctx.font = '10.5px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'right';

    const from = Math.ceil(yBot / step) * step;
    for (let t = from; t <= yTop; t += step) {
      const py = this.uToY(yearToU(t));
      if (py < this.plot.y - 1 || py > this.plot.y + this.plot.h + 1) continue;

      ctx.strokeStyle = step < 1 ? 'rgba(120,155,205,0.05)' : 'rgba(120,155,205,0.075)';
      ctx.beginPath();
      ctx.moveTo(this.plot.x, py);
      ctx.lineTo(this.plot.x + this.plot.w, py);
      ctx.stroke();

      ctx.fillStyle = 'rgba(150,175,205,0.62)';
      ctx.fillText(tickLabel(t, step), this.plot.x - 8, py + 3.5);
    }
  }

  /**
   * 窄视野（放大到几年以内）时，在中心那颗星的位置铺一层大光晕。
   * 不加这个，放大后整屏只剩黑底和一个 3px 的点，像页面坏了。
   */
  drawFocus() {
    const days = spanInDays(this.uc, this.us);
    if (days > 400) return;
    const visible = this.events.filter((e) => this.filter(e));
    if (!visible.length) return;
    let best = null, bestD = Infinity;
    for (const ev of visible) {
      const d = Math.abs(yearToU(evRange(ev).point) - this.uc);
      if (d < bestD) { bestD = d; best = ev; }
    }
    if (!best) return;
    const col = clamp(best._regionIndex, 0, REGIONS.length - 1);
    const c = this.colX(col);
    const y = this.uToY(yearToU(evRange(best).point));
    const color = regionMeta(best.region).color;
    const strength = days < 2 ? 1 : days < 40 ? 0.75 : 0.45;
    const rad = Math.min(this.plot.w * 0.55, 420) * (0.7 + strength * 0.3);
    const g = this.ctx.createRadialGradient(c.cx, y, 0, c.cx, y, rad);
    g.addColorStop(0, hexA(color, 0.17 * strength));
    g.addColorStop(0.35, hexA(color, 0.06 * strength));
    g.addColorStop(1, hexA(color, 0));
    this.ctx.fillStyle = g;
    this.ctx.beginPath();
    this.ctx.arc(c.cx, y, rad, 0, Math.PI * 2);
    this.ctx.fill();
  }

  /* ---------- 聚合光斑 ---------- */

  drawClusterGlow() {
    const { ctx } = this;
    const buckets = new Map();
    for (const ev of this.events) {
      if (!this.filter(ev)) continue;
      const r = evRange(ev);
      const col = clamp(ev._regionIndex, 0, REGIONS.length - 1);
      const py = this.uToY(yearToU((r.from + r.to) / 2));
      if (py < this.plot.y || py > this.plot.y + this.plot.h) continue;
      const key = `${col}:${Math.round(py / 14)}`;
      const b = buckets.get(key) || { col, py: 0, n: 0, color: regionMeta(ev.region).color };
      b.n++; b.py += py;
      buckets.set(key, b);
    }
    for (const b of buckets.values()) {
      if (b.n < 4) continue;
      const c = this.colX(b.col);
      const cy = b.py / b.n;
      const rad = Math.min(38, 6 + b.n * 1.8);
      const g = ctx.createRadialGradient(c.cx, cy, 0, c.cx, cy, rad);
      g.addColorStop(0, hexA(b.color, 0.18));
      g.addColorStop(1, hexA(b.color, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(c.cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /* ---------- 事件 ---------- */

  drawEvents() {
    const { ctx } = this;
    const yPerPx = this.yearsPerPx();
    this.hits = [];
    this.cands = [];

    // 先画长程事件的光带，避免盖住点
    for (const ev of this.events) {
      if (!this.filter(ev)) continue;
      const r = evRange(ev);
      const longSpan = r.years >= 60 || ev.kind === 'process';
      if (!longSpan) continue;
      const yA = this.uToY(yearToU(r.to));
      const yB = this.uToY(yearToU(r.from));
      if (yB < this.plot.y - 40 || yA > this.plot.y + this.plot.h + 40) continue;
      const col = clamp(ev._regionIndex, 0, REGIONS.length - 1);
      const c = this.colX(col);
      const color = regionMeta(ev.region).color;
      const h = Math.max(2, yB - yA);

      // 极淡的宽度渐变，让长程事件像一条"流"，而不是一根柱子或一束光
      const gx = ctx.createLinearGradient(c.cx - 5, 0, c.cx + 5, 0);
      gx.addColorStop(0, hexA(color, 0));
      gx.addColorStop(0.5, hexA(color, 0.1));
      gx.addColorStop(1, hexA(color, 0));
      ctx.fillStyle = gx;
      ctx.fillRect(c.cx - 5, yA, 10, h);

      // 虚线表示"持续"，实线会被误读成光束
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = hexA(color, 0.22);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(c.cx, yA);
      ctx.lineTo(c.cx, yB);
      ctx.stroke();
      ctx.restore();

      this.hits.push({ x: c.cx, y: (yA + yB) / 2, r: Math.max(10, h / 2), ev, shape: 'bar' });
    }

    for (const ev of this.events) {
      if (!this.filter(ev)) continue;
      const r = evRange(ev);
      const y = this.uToY(yearToU(r.point));
      if (y < this.plot.y - 30 || y > this.plot.y + this.plot.h + 30) continue;

      const col = clamp(ev._regionIndex, 0, REGIONS.length - 1);
      const c = this.colX(col);
      const color = regionMeta(ev.region).color;

      // 半径：rank 主导，缩放时略微放大
      const zoomBoost = clamp(1 + Math.log10(3650 / Math.max(spanInDays(this.uc, this.us), 1)) * 0.18, 0.8, 2.2);
      const rad = clamp((1.6 + ev.rank * 0.82) * zoomBoost, 1.6, 8);

      // 光晕 = 时间不确定度
      const uncPx = Math.min(60, Math.abs(r.to - r.from) / Math.max(yPerPx, 1e-9) / 2);
      const haloR = rad + Math.max(1.5, Math.min(uncPx, 34));
      const glow = ctx.createRadialGradient(c.cx, y, 0, c.cx, y, haloR * 2.1);
      glow.addColorStop(0, hexA(color, 0.34));
      glow.addColorStop(0.45, hexA(color, 0.10));
      glow.addColorStop(1, hexA(color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(c.cx, y, haloR * 2.1, 0, Math.PI * 2);
      ctx.fill();

      // 核心
      ctx.beginPath();
      ctx.arc(c.cx, y, rad, 0, Math.PI * 2);
      ctx.fillStyle = mix(color, '#ffffff', 0.62);
      ctx.fill();

      // 中心高光，让点看起来在发光而不是一块色块
      ctx.beginPath();
      ctx.arc(c.cx - rad * 0.2, y - rad * 0.2, Math.max(0.6, rad * 0.34), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fill();

      // 争议条目：虚线圈
      if (ev.historicity === 'disputed' || ev.status === 'disputed') {
        ctx.beginPath();
        ctx.arc(c.cx, y, rad + 5, 0, Math.PI * 2);
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = hexA(color, 0.75);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // 传说条目：空心
      if (ev.historicity === 'legendary') {
        ctx.beginPath();
        ctx.arc(c.cx, y, rad, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(5,8,15,0.9)';
        ctx.fill();
        ctx.strokeStyle = hexA(color, 0.8);
        ctx.stroke();
      }

      this.hits.push({ x: c.cx, y, r: Math.max(9, rad + 4), ev, shape: 'dot' });
      this.cands.push({
        cx: c.cx, y, rad, col, color,
        title: ev._title || ev.slug,
        year: fmtYear(r.point),
        rank: ev.rank || 3,
        colLeft: c.x, colRight: c.x + c.w,
      });
    }
  }

  /**
   * 标签：点旁边写名字和年份。
   * 星图之所以"有内容"，靠的就是这行字——只有光点会像散点图。
   * 按重要度从高到低贪心占位，同列纵向间距不够就跳过，避免糊成一团。
   */
  drawLabels() {
    const { ctx } = this;
    if (!this.cands?.length) return;

    if (this.plot.w / REGIONS.length < 86) return;
    const wide = this.us > 0.5;
    const occupied = new Map();
    let drawn = 0;
    const maxLabels = Math.max(14, Math.floor(this.plot.w / 40));

    ctx.textBaseline = 'middle';
    const sorted = [...this.cands].sort((a, b) => b.rank - a.rank);

    for (const c of sorted) {
      if (drawn >= maxLabels) break;
      if (wide && c.rank < 3) continue;

      const taken = occupied.get(c.col) || [];
      if (taken.some((y) => Math.abs(y - c.y) < 18)) continue;

      ctx.font = '500 12px ui-sans-serif, "PingFang SC", "Microsoft YaHei", sans-serif';
      const yearW = 0; // 年份宽度稍后按字体单独量
      ctx.font = '10px ui-monospace, Consolas, monospace';
      const wYear = ctx.measureText(c.year).width;

      ctx.font = '500 12px ui-sans-serif, "PingFang SC", "Microsoft YaHei", sans-serif';
      const titleW = ctx.measureText(c.title).width;

      const gap = 8;
      const colW = c.colRight - c.colLeft;
      const rightX = c.cx + c.rad + gap;
      const leftX = c.cx - c.rad - gap;
      const rightAvail = c.colRight + colW * 0.32 - rightX - wYear - 6;
      const leftAvail = leftX - (c.colLeft - colW * 0.32) - wYear - 6;

      let side, avail;
      if (titleW <= rightAvail) { side = 'right'; avail = rightAvail; }
      else if (titleW <= leftAvail) { side = 'left'; avail = leftAvail; }
      else if (rightAvail >= leftAvail) { side = 'right'; avail = rightAvail; }
      else { side = 'left'; avail = leftAvail; }
      if (avail < 24) continue;

      let label = c.title;
      if (ctx.measureText(label).width > avail) {
        while (label.length > 2 && ctx.measureText(label + '…').width > avail) label = label.slice(0, -1);
        label += '…';
      }
      const wLabel = ctx.measureText(label).width;
      const alpha = clampedAlpha(this.uc, this.us, c.rank);

      if (side === 'right') {
        ctx.textAlign = 'left';
        ctx.fillStyle = `rgba(230,239,255,${0.92 * alpha})`;
        ctx.font = '500 12px ui-sans-serif, "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillText(label, rightX, c.y - 0.5);

        ctx.font = '10px ui-monospace, Consolas, monospace';
        ctx.fillStyle = `rgba(150,175,205,${0.66 * alpha})`;
        ctx.fillText(c.year, rightX + wLabel + 6, c.y + 0.5);

        ctx.beginPath();
        ctx.moveTo(c.cx + c.rad + 2, c.y);
        ctx.lineTo(rightX - 3, c.y);
        ctx.strokeStyle = hexA(c.color, 0.3 * alpha);
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.textAlign = 'right';
        ctx.fillStyle = `rgba(230,239,255,${0.92 * alpha})`;
        ctx.font = '500 12px ui-sans-serif, "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillText(label, leftX, c.y - 0.5);

        ctx.font = '10px ui-monospace, Consolas, monospace';
        ctx.fillStyle = `rgba(150,175,205,${0.66 * alpha})`;
        ctx.fillText(c.year, leftX - wLabel - 6, c.y + 0.5);

        ctx.beginPath();
        ctx.moveTo(c.cx - c.rad - 2, c.y);
        ctx.lineTo(leftX + 3, c.y);
        ctx.strokeStyle = hexA(c.color, 0.3 * alpha);
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      void yearW;
      taken.push(c.y);
      occupied.set(c.col, taken);
      drawn++;
    }
    ctx.textBaseline = 'alphabetic';
  }

  drawHover() {
    if (!this.hover) return;
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(this.hover.x, this.hover.y, this.hover.r + 3, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(200,225,255,0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  /** 命中测试：返回最近的命中项 */
  hitTest(x, y) {
    let best = null, bestD = Infinity;
    for (const h of this.hits) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d < h.r + 4 && d < bestD) { best = h; bestD = d; }
    }
    return best;
  }
}

/* ---------- 工具 ---------- */

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

/** 视野越宽，次要事件的标签越淡，避免远景糊成一片 */
function clampedAlpha(uc, us, rank) {
  if (us < 0.34) return 1;
  if (rank >= 4) return 1;
  if (rank >= 3) return 0.82;
  return 0.55;
}

/** 选一个「好看的」刻度步长（年），使相邻标签间距接近目标 */
const STEP_PRESETS = [
  1 / 365, 1 / 30, 1 / 12, 1 / 6, 1 / 4, 1 / 2,
  1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000,
];
function niceStep(target) {
  for (const p of STEP_PRESETS) if (p >= target) return p;
  return 10000;
}

function tickLabel(t, step) {
  if (step >= 1) return fmtYear(t);
  const yi = Math.floor(t + 1e-9);
  const m = Math.min(12, Math.round((t - yi) * 12) + 1);
  return `${fmtYear(yi)}·${m}月`;
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function mix(hex, hex2, t) {
  const a = parseInt(hex.slice(1), 16), b = parseInt(hex2.slice(1), 16);
  const r = Math.round(((a >> 16) & 255) * (1 - t) + ((b >> 16) & 255) * t);
  const g = Math.round(((a >> 8) & 255) * (1 - t) + ((b >> 8) & 255) * t);
  const bl = Math.round((a & 255) * (1 - t) + (b & 255) * t);
  return `rgb(${r},${g},${bl})`;
}

/** 确定性随机，保证每次刷新星尘位置一致 */
function makeStars(n) {
  let s = 20261127;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      x: rnd(),
      y: rnd() * 4000,
      s: rnd() > 0.92 ? 1.6 : 1,
      a: 0.15 + rnd() * 0.55,
    });
  }
  return out;
}
