/**
 * time.js — 时间轴数学
 *
 * 坐标定义（与 docs/02-时间轴与缩放.md 一致）：
 *   u ∈ [0,1] 为「归一化时间位置」，0 = 现在（屏幕顶部），1 = 时间轴下界（屏幕底部）。
 *
 * 映射 f(t) = log10(1 + 距今/ K) / L
 *   —— 近现代被展开（每年占更多像素），远古被压缩。
 *   这是解决「近 200 年事件爆炸、挤成一团」的关键：若用线性刻度，现代区会糊成一团；
 *   用对数轴，最近 100 年约占轴长的 12%，足够铺开。
 *
 * 缩放：视野跨度 us 在 u 空间内连续乘法缩放，并在 6 个语义点吸附
 *   （日 / 月 / 年 / 十年 / 世纪 / 千年）。
 */

export const NOW = 2026;      // 时间轴上界（「现在」）
export const MIN = -3500;     // 时间轴下界（文明起源）
const K = 200;                // 展开系数（年）：越大，近现代展开越缓和
const D = NOW - MIN;          // 5526 年
const L = Math.log10(1 + D / K);

/** 天文年 → 归一化位置 u */
export function yearToU(y) {
  const d = Math.min(D, Math.max(0, NOW - y));
  return Math.log10(1 + d / K) / L;
}

/** 归一化位置 u → 天文年（可为小数） */
export function uToYear(u) {
  const c = Math.min(1, Math.max(0, u));
  return NOW - K * (Math.pow(10, c * L) - 1);
}

/** u 处「距今多少天」 */
export function uToDaysAgo(u) {
  return Math.max(0, (NOW - uToYear(u)) * 365.25);
}

/** 当前视野跨度（天） */
export function spanInDays(uc, us) {
  const top = uToDaysAgo(uc - us / 2);
  const bottom = uToDaysAgo(uc + us / 2);
  return Math.max(bottom - top, 1e-6);
}

/**
 * 最小视野：能放到「1 天」。
 * 注意 u 轴是非线性的，同样的 u 跨度在不同年代对应不同的天数，
 * 所以必须取最古老处的临界值，才能保证任何位置都能缩到 1 天。
 */
export const U_MIN = 1.2e-7;

/** 6 个语义吸附点（单位：天） */
export const SNAPS = [
  { days: 1, label: '日' },
  { days: 30, label: '月' },
  { days: 365, label: '年' },
  { days: 3650, label: '十年' },
  { days: 36525, label: '世纪' },
  { days: 365250, label: '千年' },
];

/** 给定中心与目标跨度，二分求解 us */
export function solveSpan(uc, targetDays) {
  let lo = U_MIN, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (spanInDays(uc, mid) < targetDays) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** 缩放后尝试吸附；返回吸附后的 us（或原值） */
export function snapSpan(uc, us) {
  const days = spanInDays(uc, us);
  for (const s of SNAPS) {
    if (Math.abs(days / s.days - 1) <= 0.08) {
      return { us: solveSpan(uc, s.days), label: s.label };
    }
  }
  return { us, label: null };
}

/** 当前视野的年份范围（用于轴标） */
export function visibleYears(uc, us) {
  return { from: uToYear(uc - us / 2), to: uToYear(uc + us / 2) };
}

/** 天文年 → 展示用中文纪年 */
export function fmtYear(y) {
  const n = Math.round(y);
  if (n <= 0) return `前 ${1 - n}`;
  return `${n}`;
}

/**
 * 读数用的纪年（顶栏「视野」与扫描线右端）。
 *
 * 窄视野里只给年份会把 12 月四舍五入成下一年——放大到「一天」时，
 * 1773 年 12 月 16 日会读成「1774」。所以：
 *   - 两年以内补月份；
 *   - 三天以内再补日子，否则「日」档读出来是「1155·11 月 — 1155·11 月」，
 *     看着像坏了，其实是同一个月。
 * 日是按 30.4 天/月估的：这里读的是对数轴上的位置，不是日历精度。
 */
export function fmtWhen(y, days) {
  if (days >= 730) return fmtYear(y);
  const yi = Math.floor(y + 1e-9);
  const m = Math.min(12, Math.floor((y - yi) * 12) + 1);
  if (days < 3) {
    const d = Math.min(30, Math.floor(((y - yi) * 12 - (m - 1)) * 30.4) + 1);
    return `${fmtYear(yi)}·${m}·${d}`;
  }
  return `${fmtYear(yi)}·${m} 月`;
}

/** 天文年 + 精度 → 完整纪年文案 */
export function fmtPrecise(tp) {
  if (!tp) return '';
  const y = fmtYear(tp.astronomical_year);
  const prec = tp.precision;
  if (prec === 'DAY' && tp.month && tp.day) return `${y} 年 ${tp.month} 月 ${tp.day} 日`;
  if (prec === 'MONTH' && tp.month) return `${y} 年 ${tp.month} 月`;
  if (prec === 'DECADE' || prec === 'CENTURY' || prec === 'MILLENNIUM') return `约 ${y} 年`;
  if (prec === 'APPROX') {
    if (tp.earliest != null && tp.latest != null)
      return `约 ${fmtYear(tp.earliest)} – ${fmtYear(tp.latest)}`;
    return `约 ${y} 年`;
  }
  return `${y} 年`;
}

/**
 * 绘制用的落点年份（docs/02 §4）。
 *
 * 只有 `astronomical_year` 一个整数是不够的：
 *   - DAY / MONTH 精度存了月日，就该落在那一天 / 那个月的中段；
 *   - 粗于「月」的条目只有年份，画在 1 月 1 日会让整列在年/月视野里整体偏出半年，
 *     所以落在该年的年中点（7 月 1 日）——这是 ADR-002 里「精度不足的条目按年中点落位」。
 *
 * 只影响画布与定位，展示文案仍然用 astronomical_year（fmtYear / fmtPrecise 不变）。
 */
export function plotYear(ev) {
  const p = ev.time.start;
  const y = evRange(ev).point;
  if (p.precision === 'DAY' && p.month && p.day) {
    return y + (MONTH_START[p.month - 1] + (p.day - 1)) / 365.25;
  }
  if (p.precision === 'MONTH' && p.month) return y + (p.month - 0.5) / 12;
  return y + 0.5;
}

/** 平年每月 1 日的累计日数，用于把「几月几日」换成一年内的位置 */
const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

/** 事件的时间区间（天文年，含不确定性） */
export function evRange(ev) {
  const s = ev.time.start;
  const e = ev.time.end;
  const lo = s.earliest != null ? s.earliest : s.astronomical_year;
  const hi = s.latest != null ? s.latest : s.astronomical_year;
  return {
    // 视觉上从上（晚）到下（早），所以 start = 较早的一端
    from: Math.min(lo, hi),
    to: Math.max(lo, hi, e ? Math.max(e.astronomical_year, e.latest ?? e.astronomical_year) : hi),
    point: s.astronomical_year,
    years: e ? Math.abs(e.astronomical_year - s.astronomical_year) : (hi - lo),
  };
}
