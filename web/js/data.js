/**
 * data.js — 数据加载与规范化
 */

export const REGIONS = [
  { id: 'ea', zh: '东亚', short: '东亚', color: '#F59E0B' },
  { id: 'eu-med', zh: '欧洲与地中海', short: '欧洲', color: '#38BDF8' },
  { id: 'wa-na', zh: '西亚与北非', short: '西亚', color: '#FB7185' },
  { id: 'sa', zh: '南亚', short: '南亚', color: '#A78BFA' },
  { id: 'am', zh: '美洲', short: '美洲', color: '#34D399' },
  { id: 'oceania', zh: '大洋洲', short: '大洋', color: '#F472B6' },
  { id: 'global', zh: '跨洲', short: '跨洲', color: '#CBD5E1' },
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
