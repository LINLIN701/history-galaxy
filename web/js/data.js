/**
 * data.js — 数据加载与规范化
 */

/**
 * 横向分区 = 历史区域（文明圈 / 交流圈），不是地理大洲。
 * 依据与取舍见 docs/01-数据规范.md 第 3 节。
 * 颜色仍取矿物颜料，相邻两列不撞色（列序即色轮上的相邻关系）。
 */
export const REGIONS = [
  { id: 'ea', zh: '东亚', short: '东亚', color: '#C4553A' },
  { id: 'sea', zh: '东南亚', short: '东南亚', color: '#C99A3E' },
  { id: 'sa', zh: '南亚', short: '南亚', color: '#4A6FA5' },
  { id: 'inner', zh: '中亚与内亚', short: '内亚', color: '#6E6A40' },
  { id: 'wa-na', zh: '西亚与北非', short: '西亚', color: '#A34A5E' },
  { id: 'eu-med', zh: '欧洲与地中海', short: '欧洲', color: '#3E8F86' },
  { id: 'ssa', zh: '撒哈拉以南非洲', short: '非洲', color: '#96552F' },
  { id: 'am', zh: '美洲', short: '美洲', color: '#5D8B63' },
  { id: 'oceania', zh: '大洋洲与太平洋', short: '大洋洲', color: '#94769B' },
];

/** 跨区域事件不占列：它不是一个地方，是一种关系 */
export const CROSS = { id: 'global', zh: '跨区域', short: '跨区域', color: '#8A93A3' };

export const CATEGORIES = [
  { id: 'person', zh: '人物' },
  { id: 'war', zh: '战争' },
  { id: 'economy', zh: '经济' },
  { id: 'geo', zh: '地理' },
  { id: 'tech', zh: '科技' },
  { id: 'thought', zh: '思想' },
  { id: 'culture', zh: '文化' },
  { id: 'polity', zh: '政法' },
  { id: 'disease', zh: '疾病' },
];

export const regionMeta = (id) =>
  id === CROSS.id ? CROSS : REGIONS.find((r) => r.id === id) || CROSS;
export const catLabel = (id) => (CATEGORIES.find((c) => c.id === id) || { zh: id }).zh;

/**
 * 读 JSON，带重试。
 *
 * GitHub Pages 的 CDN 在部署后几分钟内会出现「同一个文件，这台机器 200、那台机器 503」
 * 的情况，表现为页面停在「正在展开星图」。这种抖动重试一次就过去了，所以这里试 3 次：
 * 网络错误、5xx、429 都重试；4xx 重试没用，直接报错。
 */
async function getJSON(url, tries = 3) {
  let last = new Error(`无法读取 ${url}`);
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, 400 * i));
    let res;
    try {
      res = await fetch(url, { cache: 'no-cache' });
    } catch (e) {
      last = e;                       // 断网、连接被重置、CORS
      continue;
    }
    if (res.ok) {
      try {
        return await res.json();
      } catch (e) {
        last = e;                     // 返回了 HTML 错误页之类，重试
        continue;
      }
    }
    last = new Error(`HTTP ${res.status}`);
    if (res.status < 500 && res.status !== 429) break;
  }
  throw last;
}

/** 读取全部专题；任一专题失败不影响其他 */
export async function loadAll(base = '../data') {
  const manifest = await getJSON(`${base}/topics.json`);
  if (!Array.isArray(manifest)) throw new Error('专题清单格式不对');

  const results = await Promise.allSettled(
    manifest.map(async (m) => {
      const payload = await getJSON(`${base}/topics/${m.id}/events.json`);
      const events = (payload.events || []).map((ev) => ({
        ...ev,
        _topic: m.id,
        _title: pickText(ev.title),
        _summary: pickText(ev.summary),
        _regionIndex: REGIONS.findIndex((x) => x.id === ev.region),
        _jx: jitter(ev.id),
      }));
      return { meta: m, events };
    })
  );

  const topics = [];
  const failed = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') topics.push(r.value);
    else failed.push(`${manifest[i].id}: ${r.reason.message}`);
  });

  const events = topics.flatMap((t) => t.events);
  return { topics, events, failed };
}

function pickText(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  return obj.zh || obj.en || Object.values(obj)[0] || '';
}

/** 按 slug / id / 标题查找 */
export function findEvent(events, key) {
  if (!key) return null;
  const k = String(key).toLowerCase();
  return (
    events.find((e) => e.slug === k) ||
    events.find((e) => e.id.toLowerCase() === k) ||
    events.find((e) => e._title.toLowerCase().includes(k)) ||
    null
  );
}


/**
 * 确定性抖动（-1..1）。
 *
 * 同一区域的事件如果都画在列中线上，密集年代会连成一根柱子，看着像柱状图。
 * 列内的横向位置不编码任何信息，所以可以让它散开，形成星团的宽度。
 */
export function jitter(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (((h >>> 0) % 2000) / 2000) * 2 - 1;
}
