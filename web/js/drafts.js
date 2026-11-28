/**
 * drafts.js — 本机提交（草稿）
 *
 * 为什么要有这一层：参与不该以「有 GitHub 账号、而且能打开 github.com」为前提。
 * 国内大部分读者两样都没有，把唯一的入口放在 issue 页，等于没有入口。
 * 所以先让人在这里把东西写下来、图存下来，看得见、改得动；
 * 要进公共库时再导出成一段文本，走 issue 或 PR。
 *
 * 边界说清楚：
 *   - 只存这台设备的 localStorage，不上传、不同步、不审核。
 *   - 因此它在界面上永远显示为「本机草稿」，不冒充 published。
 *   - 图片压到 1000px / JPEG 0.7 再存，一条最多 3 张。存不下就明说存不下，
 *     不做静默丢弃。
 */

const KEY = 'hg.drafts.v1';

export const MAX_IMAGES = 3;
const MAX_EDGE = 1000;
const QUALITY = 0.7;

const blank = () => ({ name: '', items: [] });

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return blank();
    const d = JSON.parse(raw);
    return {
      name: typeof d.name === 'string' ? d.name : '',
      items: Array.isArray(d.items) ? d.items : [],
    };
  } catch {
    return blank();
  }
}

let data = load();
const listeners = new Set();

function commit(next) {
  const prev = data;
  data = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch (e) {
    data = prev;   // 存不下就回滚，别让界面显示一条其实没存住的记录
    const err = new Error('本机存储已满');
    err.code = 'quota';
    throw err;
  }
  for (const fn of listeners) fn(data);
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function uid() {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export const drafts = {
  get name() { return data.name; },

  setName(n) {
    commit({ ...data, name: String(n || '').slice(0, 24) });
  },

  items() { return data.items.slice().reverse(); },   // 新的排前面

  get(id) { return data.items.find((d) => d.id === id) || null; },

  add(input) {
    const item = {
      id: uid(),
      kind: input.kind === 'fix' ? 'fix' : 'add',
      title: String(input.title || '').trim().slice(0, 60),
      year: Number.isFinite(input.year) ? input.year : null,
      region: input.region || 'easia',
      // 分类是条目的一等属性：星图底栏按它筛，缺了就只能全塞进「文化」
      categories: Array.isArray(input.categories)
        ? input.categories.filter((c) => typeof c === 'string').slice(0, 3)
        : [],
      // 百科条目不是一句话：正文给到 6000 字，够写起因经过结果，也够并列两种说法
      note: String(input.note || '').trim().slice(0, 6000),
      url: String(input.url || '').trim(),
      images: Array.isArray(input.images) ? input.images.slice(0, MAX_IMAGES) : [],
      at: today(),
    };
    // 先写昵称再写条目：同一次 commit 会连带昵称，少一次落盘
    const next = { name: String(input.name || data.name || '').slice(0, 24), items: [...data.items, item] };
    commit(next);
    return item;
  },

  remove(id) {
    commit({ ...data, items: data.items.filter((d) => d.id !== id) });
  },

  clear() {
    commit({ ...blank(), name: data.name });
  },

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/**
 * 图片压缩。不压缩的话一张手机照片就 3MB，localStorage 立刻满。
 * 用 createImageBitmap 优先（不阻塞主线程的解码路径），失败退回 Image。
 */
export async function shrinkImage(file) {
  const bitmap = await decode(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  if (bitmap.close) bitmap.close();

  return cv.toDataURL('image/jpeg', QUALITY);
}

function decode(file) {
  if (window.createImageBitmap) {
    return createImageBitmap(file).catch(() => decodeLegacy(file));
  }
  return decodeLegacy(file);
}

function decodeLegacy(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('这张图读不出来')); };
    img.src = url;
  });
}

/** 批量处理；返回成功的结果和跳过的数量，UI 如实说明 */
export async function prepareImages(files) {
  const out = [];
  let skipped = 0;
  for (const f of files) {
    if (!f.type.startsWith('image/')) { skipped += 1; continue; }
    try {
      out.push(await shrinkImage(f));
    } catch {
      skipped += 1;
    }
  }
  return { images: out, skipped };
}

/** 导出成一段能直接贴进 issue 的文本。图片没法跟着文本走，如实写明。 */
export function toIssueText(d, name, personId) {
  const lines = [];
  lines.push(d.kind === 'add' ? `### 新条目：${d.title || '（未填标题）'}` : `### 补出处 / 纠错：${d.title || '（未填条目）'}`);
  if (d.year != null) lines.push(`- 年份：${d.year}`);
  lines.push(`- 区域：${d.region}`);
  if (d.note) lines.push(`- 说明：${d.note}`);
  if (d.url) lines.push(`- 出处：${d.url}`);
  if (d.images?.length) lines.push(`- 图片：${d.images.length} 张（需要单独附上，文本里带不走）`);
  // 带观测者 id 出去，合并时才能把这条挂回同一个人的积分，而不是记成匿名
  lines.push(`- 署名：${name || '匿名'}${personId ? ` ｜ 观测者 \`${personId}\`` : ''}`);
  lines.push(`- 记录于：${d.at}`);
  return lines.join('\n');
}
