/**
 * store.js — 本机存档（观测台）
 *
 * 刻意不接账号：观测台是你的私人观测记录，不是社交主页。存 localStorage，
 * 不上传、不追踪、不需要登录。换设备就没了——这是取舍，不是缺陷。
 * 也刻意不做「同步」：同步需要后端，而后端会把这项目从 0 成本拖走。
 */

const KEY = 'hg.observatory.v1';

/**
 * 每次都给新对象。用共享的常量做模板会让 favorites / read 这几个数组
 * 被同一个引用反复 push，最后连 clear() 都清不掉。
 */
const blank = () => ({
  favorites: [],   // 收藏的条目 id，顺序 = 收藏顺序
  read: [],        // 打开过的条目 id
  lastRead: null,  // 最后读的那条
  visits: 0,
  firstSeen: today(),
});

/** 本地日期：toISOString 走 UTC，东八区晚上会早一天 */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return blank();
    const d = JSON.parse(raw);
    return { ...blank(), ...d };
  } catch {
    // 无痕模式 / 存储被禁：退回内存态，本次会话内可用
    return blank();
  }
}

let data = load();
const listeners = new Set();

function commit() {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* 存不下就只留在内存里，不打断使用 */
  }
  for (const fn of listeners) fn(data);
}

export const store = {
  get data() { return data; },

  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  visit() {
    data.visits += 1;
    commit();
  },

  isFav(id) { return data.favorites.includes(id); },

  toggleFav(id) {
    const i = data.favorites.indexOf(id);
    if (i >= 0) data.favorites.splice(i, 1);
    else data.favorites.unshift(id);   // 新的排前面
    commit();
    return i < 0;
  },

  markRead(id) {
    if (!data.read.includes(id)) {
      data.read.push(id);
      data.lastRead = id;
      commit();
    }
  },

  favorites() { return data.favorites.slice(); },

  /** 登录合并时整体替换。去重，保持传入顺序。 */
  setFavorites(ids) {
    data.favorites = [...new Set(ids)];
    commit();
  },

  readIds() { return data.read.slice(); },
  hasRead(id) { return data.read.includes(id); },

  /** 观测台顶部的几个数：收藏 / 已读 / 覆盖率 */
  stats(total) {
    return {
      favorites: data.favorites.length,
      read: data.read.length,
      visits: data.visits,
      total,
      coverage: total ? Math.round((data.read.length / total) * 100) : 0,
    };
  },

  clear() {
    data = blank();
    commit();
  },
};
