/**
 * canvas.js — 星图画布（铜版星图风格）
 *
 * 只负责「画」和「命中测试」。状态与交互在 app.js。
 *
 * 视觉语言：
 *   点径 = 重要度，光晕 = 断代不确定度，十字光芒 = 铜版星图的记号
 *   长程过程 = 细虚线，争议 = 虚线圈，传说 = 空心
 *   扫描线 = 同一时刻的横切，把「各地同时在发生什么」画出来
 */

import {
  yearToU, uToYear, spanInDays, evRange, fmtYear, NOW,
} from './time.js';
import { REGIONS, regionMeta } from './data.js';

const TOP_PAD = 54;      // 列标题占位
const BOTTOM_PAD = 62;   // 底部胶囊栏占位
const AXIS_W = 48;       // 左侧年份轴占位

const SERIF = '"Songti SC", "SimSun", "Source Han Serif SC", Georgia, serif';
const MONO = '"JetBrains Mono", "IBM Plex Mono", Consolas, monospace';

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
    this.cands = [];
    this.highlight = null;   // Set<id>：只看某人的星时，其余压暗但不消失
    this.bgStars = makeStars(900);
    this.scanCurrent = 0;
    this.scanTarget = 0;
    this.scanActive = false;
    this.scanEase = 0.24;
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
    // 窄屏不做九栏并置——430px 除以 9 只剩 47px，任何字都放不下。
    // 改成一条中轴的单列时间轴，区域信息由颜色和顶部图例承载。
    this.mobile = this.w < 760;
    this.plot = {
      x: AXIS_W,
      y: this.mobile ? 40 : TOP_PAD,
      w: this.w - AXIS_W - 10,
      h: this.h - (this.mobile ? 40 : TOP_PAD) - BOTTOM_PAD,
    };
    if (!this.scanCurrent) {
      this.scanCurrent = this.plot.y + this.plot.h / 2;
      this.scanTarget = this.scanCurrent;
    }
  }

  setEvents(events) { this.events = events; }
  setFilter(fn) { this.filter = fn; }
  setView(uc, us) { this.uc = uc; this.us = us; }

  /**
   * 只看一部分星。其余的不隐藏——全隐了就看不出「这个人的星在整幅星图里有多稀少」，
   * 那才是这页真正要说的话。压到 0.1 左右：还在，但退成背景。
   */
  setHighlight(ids) {
    this.highlight = ids ? new Set(ids) : null;
  }

  /** 不做「高亮某人」时，把压暗系数当成 1 */
  dimFactor(ev) {
    if (!this.highlight) return 1;
    return this.highlight.has(ev.id) ? 1 : 0.09;
  }

  /** 扫描线目标位置（屏幕坐标）；不传则回到视野中心 */
  setScan(y) {
    this.scanTarget = y == null ? this.plot.y + this.plot.h / 2 : y;
  }

  /** 扫描线缓动一帧；返回是否还在移动 */
  stepScan() {
    const d = this.scanTarget - this.scanCurrent;
    if (Math.abs(d) < 0.4) { this.scanCurrent = this.scanTarget; return false; }
    this.scanCurrent += d * this.scanEase;
    return true;
  }

  scanYear() { return uToYear(this.yToU(this.scanCurrent)); }

  uToY(u) {
    const { y, h } = this.plot;
    const top = this.uc - this.us / 2;
    return y + ((u - top) / this.us) * h;
  }

  yToU(y) {
    const { y: py, h } = this.plot;
    const top = this.uc - this.us / 2;
    return top + ((y - py) / h) * this.us;
  }

  colX(i) {
    const { x, w } = this.plot;
    if (this.mobile) return { x, w, cx: x + 10 };
    const cw = w / REGIONS.length;
    return { x: x + cw * i, w: cw, cx: x + cw * (i + 0.5) };
  }

  yearsPerPx() {
    const a = uToYear(this.uc - this.us / 2);
    const b = uToYear(this.uc + this.us / 2);
    return Math.abs(b - a) / this.plot.h;
  }

  draw() {
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);
    this.drawSky();
    this.drawNebula();
    this.drawColumns();
    this.drawTicks();
    this.computeLayout();
    this.drawClusterGlow();
    this.drawFocus();
    this.drawEvents();
    this.drawLabels();
    this.drawScan();
    this.drawHover();
    this.drawPlateBorder();
  }

  /* ---------- 背景：深墨 + 灯下的暖光 ---------- */

  drawSky() {
    const { ctx, w, h } = this;

    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0c111c');
    g.addColorStop(0.42, '#070a12');
    g.addColorStop(1, '#04060c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // 顶部中央一盏极淡的黄铜色光源，像灯照在图纸上
    const warm = ctx.createRadialGradient(w * 0.46, -h * 0.12, 0, w * 0.46, -h * 0.12, h * 1.15);
    warm.addColorStop(0, 'rgba(198, 161, 91, 0.13)');
    warm.addColorStop(0.45, 'rgba(198, 161, 91, 0.038)');
    warm.addColorStop(1, 'rgba(198, 161, 91, 0)');
    ctx.fillStyle = warm;
    ctx.fillRect(0, 0, w, h);

    // 星尘：暖白，随视图轻微视差
    const shift = (this.uc * 420) % 420;
    for (const s of this.bgStars) {
      const y = ((s.y + shift) % h);
      ctx.globalAlpha = s.a * 0.42;
      ctx.fillStyle = '#f2e3c4';
      ctx.fillRect(s.x * w, y, s.s, s.s);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * 星云：每列几团极淡的区域色雾。
   *
   * 数据只有几十条时，空列会是纯黑——任何排版都救不回来。铺一层有确定性的
   * 极淡色团，空的地方也有色温，画面才像「深空」而不是「没渲染出来」。
   */
  drawNebula() {
    const { ctx } = this;
    const { y, h } = this.plot;

    // 视野越窄，星云越淡：放大时用户在看局部，背景不该有杂色
    const fade = clamp((this.us - 0.04) / 0.2, 0, 1);
    if (fade <= 0.01 || this.mobile) return;
    const shift = (this.uc * 260) % 260;

    REGIONS.forEach((r, i) => {
      const c = this.colX(i);
      for (let k = 0; k < 3; k++) {
        const seed = nebulaSeed(i * 7 + k);
        const nx = c.x + c.w * (0.18 + seed.a * 0.64);
        const ny = y + ((seed.b * h * 1.25 + shift * (0.4 + seed.c)) % (h * 1.3));
        const rad = 130 + seed.c * 200;
        const g = ctx.createRadialGradient(nx, ny, 0, nx, ny, rad);
        g.addColorStop(0, hexA(r.color, 0.16 * fade));
        g.addColorStop(0.55, hexA(r.color, 0.05 * fade));
        g.addColorStop(1, hexA(r.color, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(nx, ny, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  drawColumns() {
    const { ctx } = this;
    const { y, h } = this.plot;

    // 年份轴底栏：一条略深的竖条，让轴上的数字有依托
    const axisG = ctx.createLinearGradient(0, y, this.plot.x, y);
    axisG.addColorStop(0, 'rgba(4, 6, 11, 0.5)');
    axisG.addColorStop(1, 'rgba(6, 8, 14, 0.28)');
    ctx.fillStyle = axisG;
    ctx.fillRect(0, y, this.plot.x, h);

    if (this.mobile) {
      // 单列时间轴：一条中轴 + 极淡的整幅底色
      ctx.strokeStyle = 'rgba(198, 161, 91, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(this.plot.x + 10.5, y);
      ctx.lineTo(this.plot.x + 10.5, y + h);
      ctx.stroke();

      ctx.font = `8.5px ${MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(198, 161, 91, 0.62)';
      ctx.fillText('现在', this.plot.x - 6, y);
      ctx.textBaseline = 'alphabetic';
      return;
    }

    REGIONS.forEach((r, i) => {
      const c = this.colX(i);

      // 整栏一层平涂，不再做「中间亮、两边淡」的渐变——
      // 那个渐变会在每列正中画出一条隐形的亮带，散了看着还是挤在轴上
      ctx.fillStyle = hexA(r.color, 0.038);
      ctx.fillRect(c.x, y, c.w, h);

      if (i > 0) {
        ctx.save();
        ctx.setLineDash([1, 3]);
        ctx.strokeStyle = 'rgba(198, 161, 91, 0.18)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(c.x + 0.5, y);
        ctx.lineTo(c.x + 0.5, y + h);
        ctx.stroke();
        ctx.restore();
      }

      // 列头：编号 / 中文名 / 短线
      const narrow = c.w < 112;
      const name = narrow ? (r.short || r.zh) : r.zh;

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.font = `8px ${MONO}`;
      ctx.fillStyle = 'rgba(198, 161, 91, 0.5)';
      ctx.fillText(String(i + 1).padStart(2, '0'), c.cx, 14);

      ctx.font = `600 ${narrow ? 11.5 : 15}px ${SERIF}`;
      ctx.fillStyle = hexA(r.color, 0.95);
      ctx.fillText(name, c.cx, narrow ? 31 : 33);

      const nameW = ctx.measureText(name).width;
      ctx.fillStyle = hexA(r.color, 0.75);
      ctx.fillRect(c.cx - nameW / 2, narrow ? 40 : 44, nameW, 1.5);

      ctx.textBaseline = 'alphabetic';
    });

    // 整栏都还没有条目：在中间留一行竖排淡字。比一片黑诚实，也点题
    REGIONS.forEach((r, i) => {
      let n = 0;
      for (const ev of this.events) {
        if (ev._regionIndex === i) n++;   // 跨区域条目不计入任何一栏
      }
      if (n > 0) return;
      const c = this.colX(i);
      ctx.save();
      ctx.translate(c.cx, y + h / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.font = `11px ${SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = hexA(r.color, 0.26);
      ctx.fillText('此 栏 待 点 亮', 0, 0);
      ctx.restore();
      ctx.textBaseline = 'alphabetic';
    });

    // 「现在」线
    ctx.strokeStyle = 'rgba(198, 161, 91, 0.26)';
    ctx.beginPath();
    ctx.moveTo(this.plot.x, y + 0.5);
    ctx.lineTo(this.plot.x + this.plot.w, y + 0.5);
    ctx.stroke();

    // 轴顶一个朝上的三角，表示「这条线以上是现在」
    ctx.beginPath();
    ctx.moveTo(this.plot.x - 4, y + 4);
    ctx.lineTo(this.plot.x - 9, y + 11);
    ctx.lineTo(this.plot.x + 1, y + 11);
    ctx.closePath();
    ctx.fillStyle = 'rgba(198, 161, 91, 0.75)';
    ctx.fill();
  }

  /* ---------- 刻度：仪器分度 ---------- */

  drawTicks() {
    const { ctx } = this;
    const step = niceStep(this.yearsPerPx() * 62);
    const yTop = uToYear(this.uc - this.us / 2);
    const yBot = uToYear(this.uc + this.us / 2);

    // 纵轴
    ctx.strokeStyle = 'rgba(198, 161, 91, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.plot.x - 0.5, this.plot.y);
    ctx.lineTo(this.plot.x - 0.5, this.plot.y + this.plot.h);
    ctx.stroke();

    const from = Math.ceil(yBot / step) * step;
    let n = 0;
    for (let t = from; t <= yTop; t += step) {
      const py = this.uToY(yearToU(t));
      if (py < this.plot.y - 1 || py > this.plot.y + this.plot.h + 1) continue;

      const major = n % 3 === 0;
      ctx.strokeStyle = major ? 'rgba(198, 161, 91, 0.1)' : 'rgba(198, 161, 91, 0.045)';
      ctx.beginPath();
      ctx.moveTo(this.plot.x, py + 0.5);
      ctx.lineTo(this.plot.x + this.plot.w, py + 0.5);
      ctx.stroke();

      // 轴上的小刻度
      ctx.strokeStyle = major ? 'rgba(198, 161, 91, 0.55)' : 'rgba(198, 161, 91, 0.25)';
      ctx.beginPath();
      ctx.moveTo(this.plot.x - (major ? 7 : 4), py + 0.5);
      ctx.lineTo(this.plot.x - 0.5, py + 0.5);
      ctx.stroke();

      if (major) {
        ctx.font = `500 12.5px ${SERIF}`;
        ctx.fillStyle = 'rgba(228, 212, 178, 0.92)';
        ctx.textAlign = 'right';
        ctx.fillText(tickLabel(t, step), this.plot.x - 12, py + 4.5);
      } else {
        ctx.font = `8.5px ${MONO}`;
        ctx.fillStyle = 'rgba(154, 146, 127, 0.44)';
        ctx.textAlign = 'right';
        ctx.fillText(tickLabel(t, step), this.plot.x - 12, py + 3);
      }
      n++;
    }
  }

  /* ---------- 落点 ---------- */

  /**
   * 每颗星画在哪里。
   *
   * 纵向位置编码时间，不能动。横向不编码任何信息——它唯一的职责是「别挤」。
   * 所以这里把整列宽度都交给散布用：按 id 的确定性哈希铺满列宽的 ±42%，
   * 再对「同一列、时间相近」的点做一次横向推离，避免同一年代的几个事件
   * 叠成一个墨点。
   *
   * 早先只散到 ±0.2 列宽，七列就变成七根竖线，看着像柱状图不像星图。
   */
  computeLayout() {
    this.pos = new Map();
    const days = spanInDays(this.uc, this.us);
    const zoomBoost = clamp(1 + Math.log10(3650 / Math.max(days, 1)) * 0.16, 0.82, 2.1);
    const byCol = new Map();

    for (const ev of this.events) {
      if (!this.filter(ev)) continue;
      const y = this.uToY(yearToU(evRange(ev).point));
      if (y < this.plot.y - 90 || y > this.plot.y + this.plot.h + 90) continue;
      // 跨区域事件不属于任何一列：col = -1，落点在整幅宽度上散开
      const col = ev._regionIndex < 0 ? -1 : clamp(ev._regionIndex, 0, REGIONS.length - 1);
      const rad = clamp((1.8 + (ev.rank || 3) * 0.9) * zoomBoost, 1.8, 8.4);
      if (!byCol.has(col)) byCol.set(col, []);
      byCol.get(col).push({ ev, y, col, rad, x: 0, cross: col < 0 });
    }

    for (const [col, list] of byCol) {
      const c = col < 0 ? null : this.colX(col);
      // 窄屏是一条中轴时间轴：点只落在轴的右侧，像从轴上甩出去的星屑，不压线
      let mid, half;
      if (col < 0) {
        mid = this.plot.x + this.plot.w / 2;
        half = this.plot.w / 2 - 26;
      } else if (this.mobile) {
        mid = c.cx + c.w * 0.33; half = c.w * 0.19;
      } else {
        mid = c.cx; half = c.w * 0.38;
      }
      const lo = mid - half, hi = mid + half;

      for (const it of list) it.x = mid + (it.ev._jx || 0) * half;

      list.sort((a, b) => a.y - b.y);
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        // 只和纵向 13px 内的近邻比：再远视觉上就是两颗独立的星
        for (let k = i - 1; k >= 0; k--) {
          const b = list[k];
          if (a.y - b.y > 13) break;
          const gap = a.rad + b.rad + 5;
          const d = a.x - b.x;
          if (Math.abs(d) >= gap) continue;
          const dir = d === 0 ? ((a.ev._jx ?? 0) >= 0 ? 1 : -1) : Math.sign(d);
          a.x = b.x + dir * gap;
        }
        a.x = clamp(a.x, lo, hi);
        this.pos.set(a.ev.id, a);
      }
    }
  }

  /* ---------- 聚合光斑 ---------- */

  drawClusterGlow() {
    const { ctx } = this;
    const buckets = new Map();
    for (const ev of this.events) {
      if (!this.filter(ev)) continue;
      const p = this.pos.get(ev.id);
      if (!p) continue;
      const col = p.col;
      const py = p.y;
      if (py < this.plot.y || py > this.plot.y + this.plot.h) continue;
      const key = `${col}:${Math.round(py / 14)}`;
      const b = buckets.get(key) || { col, px: 0, py: 0, n: 0, color: regionMeta(ev.region).color };
      b.n++; b.py += py; b.px += p.x;
      buckets.set(key, b);
    }
    for (const b of buckets.values()) {
      if (b.n < 4) continue;
      const bx = b.px / b.n;
      const cy = b.py / b.n;
      const rad = Math.min(40, 7 + b.n * 1.7);
      const g = ctx.createRadialGradient(bx, cy, 0, bx, cy, rad);
      g.addColorStop(0, hexA(b.color, 0.16));
      g.addColorStop(1, hexA(b.color, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(bx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * 窄视野时，在中心那颗星的位置铺一层大光晕。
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
    const p = this.pos.get(best.id);
    if (!p) return;
    const y = p.y;
    const color = regionMeta(best.region).color;
    const strength = days < 2 ? 1 : days < 40 ? 0.72 : 0.4;
    const rad = Math.min(this.plot.w * 0.5, 400) * (0.7 + strength * 0.3);
    const g = this.ctx.createRadialGradient(p.x, y, 0, p.x, y, rad);
    g.addColorStop(0, hexA(color, 0.16 * strength));
    g.addColorStop(0.38, hexA(color, 0.055 * strength));
    g.addColorStop(1, hexA(color, 0));
    this.ctx.fillStyle = g;
    this.ctx.beginPath();
    this.ctx.arc(p.x, y, rad, 0, Math.PI * 2);
    this.ctx.fill();
  }

  /* ---------- 事件 ---------- */

  drawEvents() {
    const { ctx } = this;
    const yPerPx = this.yearsPerPx();
    this.hits = [];
    this.cands = [];

    // 长程过程：细虚线 + 极淡带
    for (const ev of this.events) {
      if (!this.filter(ev)) continue;
      const p = this.pos.get(ev.id);
      if (!p) continue;
      const r = evRange(ev);
      const longSpan = r.years >= 60 || ev.kind === 'process';
      if (!longSpan) continue;
      if (this.mobile) continue;   // 单列模式下长程带会和轴线叠在一起，没有信息
      const yA = this.uToY(yearToU(r.to));
      const yB = this.uToY(yearToU(r.from));
      if (yB < this.plot.y - 40 || yA > this.plot.y + this.plot.h + 40) continue;
      const color = regionMeta(ev.region).color;
      const hh = Math.max(2, yB - yA);
      const ex = p.x;

      ctx.save();
      ctx.globalAlpha = this.dimFactor(ev);

      const gx = ctx.createLinearGradient(ex - 4, 0, ex + 4, 0);
      gx.addColorStop(0, hexA(color, 0));
      gx.addColorStop(0.5, hexA(color, 0.11));
      gx.addColorStop(1, hexA(color, 0));
      ctx.fillStyle = gx;
      ctx.fillRect(ex - 4, yA, 8, hh);

      // 虚线表示「持续」，实线会被误读成光束
      ctx.save();
      ctx.setLineDash([2, 7]);
      ctx.strokeStyle = hexA(color, 0.34);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ex + 0.5, yA);
      ctx.lineTo(ex + 0.5, yB);
      ctx.stroke();
      ctx.restore();

      this.hits.push({ x: ex, y: (yA + yB) / 2, r: Math.max(10, hh / 2), ev, shape: 'bar' });
      ctx.restore();
    }

    for (const ev of this.events) {
      if (!this.filter(ev)) continue;
      const p = this.pos.get(ev.id);
      if (!p) continue;
      const r = evRange(ev);
      const y = p.y;
      if (y < this.plot.y - 30 || y > this.plot.y + this.plot.h + 30) continue;

      const c = p.col < 0
        ? { x: this.plot.x, w: this.plot.w }
        : this.colX(p.col);
      const color = regionMeta(ev.region).color;
      const ex = p.x;
      const rad = p.rad;

      // 只看一个人的星时，其余压成背景。不隐藏：一片空白说明不了「他点亮了多少」
      const alpha0 = this.dimFactor(ev);
      const dimmed = alpha0 < 1;
      ctx.save();
      ctx.globalAlpha = alpha0;

      // 光晕 = 时间不确定度
      const uncPx = Math.min(60, Math.abs(r.to - r.from) / Math.max(yPerPx, 1e-9) / 2);
      const haloR = rad + Math.max(1.5, Math.min(uncPx, 32));
      const glow = ctx.createRadialGradient(ex, y, 0, ex, y, haloR * 2.2);
      glow.addColorStop(0, hexA(color, 0.5));
      glow.addColorStop(0.4, hexA(color, 0.16));
      glow.addColorStop(1, hexA(color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(ex, y, haloR * 2.2, 0, Math.PI * 2);
      ctx.fill();

      // 跨区域事件：空心圈 + 标签上注「跨区域」。
      // 它不占列，所以不给它画列带；等弧线层做出来，再改成连到具体几栏的曲线。
      // 十字光芒：铜版星图的记号。星太多时只给重要事件画，否则一片乱麻
      const showCross = rad > 3.1 || spanInDays(this.uc, this.us) < 900;
      if (showCross && ev.historicity !== 'legendary') {
        const arm = rad * 4.6 + 5;
        const gg = ctx.createLinearGradient(ex - arm, y, ex + arm, y);
        gg.addColorStop(0, hexA(color, 0));
        gg.addColorStop(0.5, hexA(color, p.cross ? 0.5 : 0.72));
        gg.addColorStop(1, hexA(color, 0));
        ctx.strokeStyle = gg;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(ex - arm, y + 0.5);
        ctx.lineTo(ex + arm, y + 0.5);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(ex + 0.5, y - arm * 0.55);
        ctx.lineTo(ex + 0.5, y + arm * 0.55);
        ctx.stroke();
      }

      // 核心
      ctx.beginPath();
      ctx.arc(ex, y, rad, 0, Math.PI * 2);
      if (p.cross) {
        // 空心：这颗星不属于任何一栏，别让它看起来像「某地的点」
        ctx.fillStyle = 'rgba(6, 9, 16, 0.92)';
        ctx.fill();
        ctx.strokeStyle = hexA(color, 0.95);
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else {
        ctx.fillStyle = mix(color, '#fbf5e6', 0.5);
        ctx.fill();
      }

      if (!p.cross) {
        ctx.beginPath();
        ctx.arc(ex - rad * 0.22, y - rad * 0.22, Math.max(0.5, rad * 0.3), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 252, 244, 0.92)';
        ctx.fill();
      }

      if (ev.historicity === 'disputed' || ev.status === 'disputed') {
        ctx.beginPath();
        ctx.arc(ex, y, rad + 4.5, 0, Math.PI * 2);
        ctx.setLineDash([1.5, 2.5]);
        ctx.strokeStyle = hexA(color, 0.8);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (ev.historicity === 'legendary') {
        ctx.beginPath();
        ctx.arc(ex, y, rad, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(5, 7, 12, 0.92)';
        ctx.fill();
        ctx.strokeStyle = hexA(color, 0.85);
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      this.hits.push({ x: ex, y, r: Math.max(9, rad + 4), ev, shape: 'dot' });
      this.cands.push({
        cx: ex, y, rad, col: p.col, color,
        title: ev._title || ev.slug,
        year: fmtYear(r.point),
        rank: ev.rank || 3,
        cross: !!p.cross,
        dim: dimmed,
        colLeft: c.x, colRight: c.x + c.w,
      });
      ctx.restore();
    }
  }

  /**
   * 标签：两行制 —— 名字在上、纪年在下。
   *
   * 九栏加侧栏之后每列只剩约 110px，单行「名字 + 年份」会被截成
   * 「阿波罗 11 …」。两行制让名字独占一行，并允许向左/右各溢出半列——
   * 相邻列的星在自己列的中心，所以溢出不会撞上星，只会压在空白处。
   * 真正的冲突用矩形占位检测解决：同高且水平区间重叠就不画。
   */
  drawLabels() {
    const { ctx } = this;
    if (!this.cands?.length) return;
    const colW = this.plot.w / REGIONS.length;
    if (!this.mobile && colW < 78) return;

    const wide = this.us > 0.5;
    const placed = [];
    let drawn = 0;
    const maxLabels = Math.max(18, Math.floor(this.plot.w / 30));
    const maxW = this.mobile ? this.plot.w - 46 : Math.min(196, colW * 1.3);

    ctx.textBaseline = 'alphabetic';
    const sorted = [...this.cands].sort((a, b) => b.rank - a.rank);

    /** 按可用宽度截断；宽度不足 40px 就放弃（挤成两个字没有信息） */
    const fit = (text, max) => {
      if (max < 40) return null;
      if (ctx.measureText(text).width <= max) return text;
      let t = text;
      while (t.length > 2 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1);
      return t + '…';
    };

    for (const c of sorted) {
      if (drawn >= maxLabels) break;
      if (c.dim) continue;                 // 压暗的星不配标签，否则一片字盖住背景
      if (wide && c.rank < 3) continue;

      const gap = 11;
      const rx = c.cx + c.rad + gap;
      const lx = c.cx - c.rad - gap;
      const spaceR = this.plot.x + this.plot.w - 4 - rx;
      const spaceL = lx - (this.plot.x + 4);

      // 先看哪边真放得下：右边够放一整行就优先右，否则用左边。
      // （只按「离边界还有 26px」判断会导致窄屏上的字被屏幕边缘切掉。）
      let side = null, x1 = 0, x2 = 0, label = null;
      const trySide = (dir) => {
        ctx.font = `500 12px ${SERIF}`;
        const max = Math.min(maxW, dir > 0 ? spaceR : spaceL);
        const t = fit(c.title, max);
        if (!t) return false;
        const tw = ctx.measureText(t).width;
        const a = dir > 0 ? rx : lx - tw;
        if (!free(placed, a, a + tw, c.y)) return false;
        label = t; x1 = a; x2 = a + tw; side = dir > 0 ? 'right' : 'left';
        return true;
      };
      const preferRight = spaceR >= Math.min(maxW, 96);
      if (preferRight) { if (!trySide(1)) trySide(-1); }
      else if (!trySide(-1)) trySide(1);
      if (!side) continue;

      const alpha = clampedAlpha(this.us, c.rank);
      ctx.textAlign = side === 'right' ? 'left' : 'right';
      const anchor = side === 'right' ? x1 : x2;

      ctx.font = `500 12px ${SERIF}`;
      ctx.fillStyle = `rgba(242, 235, 219, ${0.93 * alpha})`;
      ctx.fillText(label, anchor, c.y - 3);

      ctx.font = `8.6px ${MONO}`;
      ctx.fillStyle = `rgba(198, 161, 91, ${0.8 * alpha})`;
      ctx.fillText(c.cross ? `${c.year} · 跨区域` : c.year, anchor, c.y + 9);

      // 极短引线，说明这行字属于哪颗星
      ctx.beginPath();
      if (side === 'right') {
        ctx.moveTo(c.cx + c.rad + 2, c.y + 0.5);
        ctx.lineTo(x1 - 3, c.y + 0.5);
      } else {
        ctx.moveTo(c.cx - c.rad - 2, c.y + 0.5);
        ctx.lineTo(x2 + 3, c.y + 0.5);
      }
      ctx.strokeStyle = hexA(c.color, 0.3 * alpha);
      ctx.lineWidth = 1;
      ctx.stroke();

      placed.push({ x1: x1 - 2, x2: x2 + 2, y: c.y });
      drawn++;
    }
  }

  /**
   * 扫描线：一条黄铜色细线横穿七列。
   * 每列中心一个刻度，若该列在此刻附近有事件，刻度变成亮菱形。
   * —— 这是「同一时刻横向对照」唯一被界面表达出来的地方。
   */
  drawScan() {
    const { ctx } = this;
    const y = Math.round(this.scanCurrent) + 0.5;
    if (y < this.plot.y || y > this.plot.y + this.plot.h) return;

    const x0 = this.mobile ? this.plot.x + 10 : this.plot.x;
    const x1 = this.plot.x + this.plot.w;

    const a = this.scanActive ? 0.52 : 0.42;
    const lg = ctx.createLinearGradient(x0, 0, x1, 0);
    lg.addColorStop(0, `rgba(198, 161, 91, ${a * 0.3})`);
    lg.addColorStop(0.1, `rgba(198, 161, 91, ${a})`);
    lg.addColorStop(0.9, `rgba(198, 161, 91, ${a})`);
    lg.addColorStop(1, `rgba(198, 161, 91, ${a * 0.3})`);
    ctx.strokeStyle = lg;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();

    // 左端游标把手：短竖线 + 三角，让它读起来是「量具」
    const handle = this.scanActive ? 0.95 : 0.6;
    ctx.strokeStyle = `rgba(240, 217, 166, ${handle})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x0 - 3.5, y - 7);
    ctx.lineTo(x0 - 3.5, y + 7);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x0 - 1, y);
    ctx.lineTo(x0 + 4, y - 3.2);
    ctx.lineTo(x0 + 4, y + 3.2);
    ctx.closePath();
    ctx.fillStyle = `rgba(240, 217, 166, ${handle})`;
    ctx.fill();

    if (this.mobile) return;

    // 每列刻度：此刻有事的变亮菱形
    REGIONS.forEach((r, i) => {
      const c = this.colX(i);
      let near = null, nd = Infinity;
      for (const ev of this.events) {
        if (!this.filter(ev)) continue;
        if (ev._regionIndex !== i) continue;   // 跨区域条目不落到任何一栏的刻度上
        const ey = this.uToY(yearToU(evRange(ev).point));
        const d = Math.abs(ey - y);
        if (d < nd) { nd = d; near = ev; }
      }

      const hit = near && nd < 11;
      if (hit) {
        const rr = 3.4;
        ctx.beginPath();
        ctx.moveTo(c.cx, y - rr - 1);
        ctx.lineTo(c.cx + rr, y);
        ctx.lineTo(c.cx, y + rr + 1);
        ctx.lineTo(c.cx - rr, y);
        ctx.closePath();
        ctx.fillStyle = hexA(r.color, 0.95);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 250, 235, 0.75)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(c.cx, y - 2.5);
        ctx.lineTo(c.cx + 0.6, y);
        ctx.lineTo(c.cx, y + 2.5);
        ctx.lineTo(c.cx - 0.6, y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(198, 161, 91, 0.32)';
        ctx.fill();
      }
    });
  }

  /** 图版边框：极细的一圈铜线，把画布收成一张「图」 */
  drawPlateBorder() {
    const { ctx } = this;
    if (this.mobile) return;
    const { x, y, w, h } = this.plot;
    ctx.strokeStyle = 'rgba(198, 161, 91, 0.13)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  drawHover() {
    if (!this.hover) return;
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(this.hover.x, this.hover.y, this.hover.r + 3, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(240, 217, 166, 0.7)';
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

/** 同高且水平区间重叠 → 该位置不可用 */
function free(placed, x1, x2, y) {
  for (const p of placed) {
    if (Math.abs(p.y - y) < 21 && !(x2 < p.x1 || x1 > p.x2)) return false;
  }
  return true;
}

/** 视野越宽，次要事件的标签越淡 */
function clampedAlpha(us, rank) {
  if (us < 0.34) return 1;
  if (rank >= 4) return 1;
  if (rank >= 3) return 0.82;
  return 0.58;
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

/** 确定性随机，星云位置固定 */
function nebulaSeed(n) {
  let s = (n + 1) * 2654435761 % 4294967296;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  return { a: rnd(), b: rnd(), c: rnd() };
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
      s: rnd() > 0.96 ? 2 : rnd() > 0.7 ? 1.4 : 1,
      a: 0.12 + rnd() * 0.5,
    });
  }
  return out;
}
