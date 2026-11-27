/**
 * data.js — 数据加载与规范化
 */

export const REGIONS = [
  // 矿物颜料色，不用霓虹——这是一个印刷/仪器质感的产品
  { id: 'ea', zh: '东亚', short: '东亚', color: '#C4553A' },
  { id: 'eu-med', zh: '欧洲与地中海', short: '欧洲', color: '#3E8F86' },
  { id: 'wa-na', zh: '西亚与北非', short: '西亚', color: '#A34A5E' },
  { id: 'sa', zh: '南亚', short: '南亚', color: '#4A6FA5' },
  { id: 'am', zh: '美洲', short: '美洲', color: '#5D8B63' },
  { id: 'oceania', zh: '大洋洲', short: '大洋', color: '#94769B' },
  { id: 'global', zh: '跨洲', short: '跨洲', color: '#8A93A3' },
];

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

export const regionMeta = (id) => REGIONS.find((r) => r.id === id) || REGIONS[6];
export const catLabel = (id) => (CATEGORIES.find((c) => c.id === id) || { zh: id }).zh;

/** 读取全部专题；任一专题失败不影响其他 */
export async function loadAll(base = '../data') {
  const res = await fetch(`${base}/topics.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`无法读取专题清单：${res.status}`);
  const manifest = await res.json();

  const results = await Promise.allSettled(
    manifest.map(async (m) => {
      const r = await fetch(`${base}/topics/${m.id}/events.json`, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`${m.id}: HTTP ${r.status}`);
      const payload = await r.json();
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
function jitter(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (((h >>> 0) % 2000) / 2000) * 2 - 1;
}
