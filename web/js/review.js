/**
 * review.js — 审核台的纯逻辑（不碰 DOM）
 *
 * 单独拆出来只有一个理由：`toEvent()` 生成的条目必须严格过 data/schema，
 * 这件事得能在命令行里被验证，不能靠肉眼在浏览器里看。
 * 所以这里不放任何 DOM、任何 localStorage。
 */

export const REGION = {
  ea: '东亚', sea: '东南亚', sa: '南亚', inner: '中亚与内亚', 'wa-na': '西亚与北非',
  'eu-med': '欧洲与地中海', ssa: '撒哈拉以南非洲', am: '美洲', oceania: '大洋洲与太平洋',
  global: '跨区域',
};

export const STATE_LABEL = { pending: '待审', approved: '已通过', rejected: '已驳回' };

/** 白名单照抄 data/schema/event.schema.json 的 categories.items.enum */
export const CAT_IDS = ['person', 'war', 'economy', 'geo', 'tech', 'thought', 'culture', 'polity', 'disease'];
export const CAT_ZH = {
  person: '人物', war: '战争', economy: '经济', geo: '地理', tech: '科技',
  thought: '思想', culture: '文化', polity: '政法', disease: '疾病',
};

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 字段都在本地控制范围内，只做形状收敛，不做业务校验——校验留给通过那一步 */
export function normalize(d) {
  if (!d || typeof d !== 'object') return null;
  const yearNum = d.year === '' || d.year == null ? null : Number(d.year);
  const out = {
    title: String(d.title || '').trim().slice(0, 80),
    year: Number.isFinite(yearNum) ? yearNum : null,
    region: REGION[d.region] ? d.region : 'ea',
    // 分类由投稿人自己挑，这里只做白名单过滤，不替他补默认值
    categories: Array.isArray(d.categories)
      ? d.categories.filter((c) => CAT_IDS.includes(c)).slice(0, 3)
      : [],
    note: String(d.note || d.summary || '').trim().slice(0, 6000),
    url: String(d.url || '').trim().slice(0, 500),
    name: String(d.name || '').trim().slice(0, 24),
    obs: String(d.obs || '').trim().slice(0, 40),
    kind: d.kind === 'fix' ? 'fix' : 'add',
    at: String(d.at || today()).slice(0, 10),
    images: Array.isArray(d.images) ? d.images.filter((x) => typeof x === 'string').slice(0, 6) : [],
    _state: 'pending',
    // 加随机尾巴：同一批导入的几条，ISO 时间戳可能落在同一毫秒，撞了就选不中
    _addedAt: `${new Date().toISOString()}-${Math.random().toString(36).slice(2, 7)}`,
  };
  return out.title ? out : null;
}

/** 「复制成提交文本」那段格式是固定的，按前缀取最稳；图片带不走，如实为空 */
export function parseMarkdown(text) {
  return String(text)
    .split(/^###\s+/m)
    .filter((b) => b.trim())
    .map((block) => {
      const lines = block.split('\n');
      const head = (lines.shift() || '').trim();
      const kind = /补出处|纠错/.test(head) ? 'fix' : 'add';
      const title = head.replace(/^(新条目|补出处\s*\/\s*纠错)\s*[:：]\s*/, '').trim();
      const get = (k) => {
        const m = new RegExp(`^-\\s*${k}\\s*[:：](.*)$`, 'm').exec(block);
        return m ? m[1].trim() : '';
      };
      const sig = get('署名');
      const m = /观测者\s*`([^`]+)`/.exec(sig);
      const yearRaw = get('年份');
      const cats = get('分类').split(/[、,，/\s]+/)
        .map((t) => Object.keys(CAT_ZH).find((id) => CAT_ZH[id] === t))
        .filter(Boolean);
      return normalize({
        kind,
        title,
        year: yearRaw ? Number(yearRaw) : null,
        region: get('区域'),
        categories: cats,
        note: get('说明'),
        url: get('出处'),
        name: m ? sig.replace(/｜.*$/, '').trim() : sig,
        obs: m ? m[1] : '',
        at: get('记录于'),
        images: [],
      });
    })
    .filter(Boolean);
}

/** 两种输入都收：JSON（带图、完整）与 markdown（不带图、好粘贴） */
export function parseAny(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  if (t.startsWith('[') || t.startsWith('{')) {
    const j = JSON.parse(t);
    const arr = Array.isArray(j) ? j : (j.items || j.events || [j]);
    return arr.map(normalize).filter(Boolean);
  }
  return parseMarkdown(t);
}

/** 硬拦：schema 过不了的，通过也没意义 */
export function blockOf(item) {
  if (item.year == null) return '缺年份：time.start.astronomical_year 是必填整数，补上才能通过';
  return '';
}

/** 软提示：能通过，但要知道自己在放过什么 */
export function warnOf(item) {
  const w = [];
  if (!item.url) w.push('没有出处。通过后状态只能是 draft，不能标 published');
  if (!item.obs) w.push('没有观测者 id，这条记不到任何人的积分上');
  if (!item.note) w.push('没有说明，星图抽屉里会是一行空摘要');
  if (item.region === 'global') w.push('跨区域条目要通过后补 regions 数组（至少 2 栏），否则校验器会拦');
  return w;
}

export function slugFor(eid, day = today()) {
  return `sub-${day.replace(/-/g, '')}-${String(eid).slice(-3)}`;
}

/**
 * 一条投稿 → 一条符合 data/schema 的 event。
 *
 * 刻意保守：categories 只给 culture，rank 给 3，civilizations 留空。
 * 这些是需要判断的字段，不该由投稿内容自动决定——宁可留空让人后来补，
 * 也不要机器猜一个看起来像模像样的错值。
 *
 * 有 http(s) 出处才标 published；否则 draft。这条不能松：
 * 「通过了」和「可发布」是两回事。
 */
export function toEvent(item) {
  const published = !!item.url && /^https?:\/\//i.test(item.url);
  const credits = item.obs
    ? [{
      by: item.obs,
      role: item.kind === 'fix' ? 'verify' : 'author',
      at: item._decidedAt || today(),
      note: item.name || '',
    }]
    : [];
  const ev = {
    id: item._eid,
    slug: item._slug,
    kind: 'point',
    title: { zh: item.title },
    summary: { zh: item.note || '' },
    time: {
      start: {
        astronomical_year: item.year,
        month: null,
        day: null,
        precision: 'YEAR',
        raw: `${item.year} 年（投稿人自填）`,
      },
      end: null,
    },
    places: [],
    region: item.region,
    civilizations: [],
    categories: Array.isArray(item.categories) && item.categories.length
      ? item.categories.slice(0, 3)
      : ['culture'],
    rank: 3,
    historicity: 'documented',
    part_of: null,
    related: [],
    claims: published
      ? [{
        // 投稿人贴的链接，审核员点「通过」等于认了这条来源。但没做独立核实，
        // 所以 confidence 记 low、statement 里写明「未经独立核实」——不冒充查证过。
        source_type: 'database',
        statement: { zh: '投稿人提供的来源，尚未经独立核实' },
        url: item.url,
        license: '未记',
        confidence: 'low',
      }]
      : [],
    status: published ? 'published' : 'draft',
    provenance: {
      created_by: null,
      created_at: item.at || today(),
      ai_assisted: false,
      topic: 'submitted',
    },
    credits,
  };
  if (item.images && item.images.length) {
    // 导出时先挂 dataURL，合并脚本负责落成 data/media/ 下的文件并改写成相对路径
    ev.images = item.images.map((src, k) => ({
      src,
      caption: { zh: `${item.title}（图 ${k + 1}）` },
      credit: item.name || '',
      license: 'CC BY-SA 4.0',
    }));
  }
  return ev;
}
