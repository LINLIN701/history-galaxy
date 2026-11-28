/**
 * observer.js — 本机观测者身份（不需要 GitHub，不需要服务器）
 *
 * 为什么要有这一层：积分必须挂在一个稳定的 id 上，否则「我提交了 5 条」
 * 永远只能是一句自述。但让国内读者为了拿积分去注册 GitHub、还要能打开
 * github.com，等于把积分发给少数人。
 *
 * 做法是把「账号」缩到最小：一串 8 位恢复码就是身份本身。
 *   - id 由恢复码派生（deriveId），所以任何设备输入同一串码，算出的 id 一样；
 *   - 码存在本机 localStorage，抄在纸上、记在备忘录里都能带走；
 *   - 没有密码、没有邮箱、没有服务器，也就没有可泄露的东西。
 *
 * 代价说清楚：谁拿到这串码，谁就能用这个身份提交。它保护的是「积分归属」，
 * 不是「隐私」——本来也没存隐私。丢码 = 丢这个身份的积分，换一串重来。
 */

const KEY = 'hg.observer.v1';

/** Crockford Base32：去掉 I L O U，避免手抄歧义 */
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 用户抄成这些就帮他改回来 */
const FIX = { I: '1', L: '1', O: '0', U: 'V' };

export const CODE_LEN = 8;

/** 把用户输入的恢复码洗成规范形式；不合法返回空串 */
export function normalizeCode(raw) {
  const s = String(raw || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .split('')
    .map((c) => FIX[c] || c)
    .join('');
  if (s.length !== CODE_LEN) return '';
  for (const c of s) if (ABC.indexOf(c) < 0) return '';
  return s;
}

/** K7M2QP9X → K7M2-QP9X，中间那道横杠只是给人看的 */
export function formatCode(code) {
  const c = normalizeCode(code);
  return c ? `${c.slice(0, 4)}-${c.slice(4)}` : '';
}

/** FNV-1a，两轮加盐凑够长度。不是安全边界，只保证「同码同 id」 */
function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function deriveId(code) {
  const c = normalizeCode(code);
  if (!c) return '';
  const a = fnv(`hg.obs.a:${c}`).toString(36).padStart(7, '0');
  const b = fnv(`hg.obs.b:${c}`).toString(36).padStart(7, '0');
  return `obs-${(a + b).slice(0, 12)}`;
}

function randomCode() {
  const buf = new Uint8Array(CODE_LEN);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < CODE_LEN; i += 1) buf[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < CODE_LEN; i += 1) out += ABC[buf[i] % 32];
  return out;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || !normalizeCode(o.code)) return null;
    return {
      code: normalizeCode(o.code),
      id: deriveId(o.code),
      name: String(o.name || '').slice(0, 24),
      created: o.created || '',
    };
  } catch {
    return null;
  }
}

let data = load();
const listeners = new Set();

function save(next) {
  data = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    /* 无痕模式：这次的会话里还能用，关了就没 */
  }
  for (const fn of listeners) fn(data);
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function make(name) {
  const code = randomCode();
  return { code, id: deriveId(code), name: String(name || '').trim().slice(0, 24), created: today() };
}

export const observer = {
  /** { id, name, code, created } | null */
  get() {
    return data;
  },

  get id() {
    return data ? data.id : '';
  },

  get name() {
    return data ? data.name : '';
  },

  get code() {
    return data ? formatCode(data.code) : '';
  },

  /**
   * 提交前调用：没身份就按这个昵称建一个，有身份就只更新昵称。
   * 返回 true 表示「这一次新建了身份」，界面据此提醒用户抄走恢复码。
   */
  adopt(name) {
    const n = String(name || '').trim().slice(0, 24);
    if (!data) {
      if (!n) return false;
      save(make(n));
      return true;
    }
    if (n && n !== data.name) save({ ...data, name: n });
    return false;
  },

  /** 用恢复码接回原来的身份。返回接上的身份，码不合法返回 null */
  restore(rawCode, name) {
    const code = normalizeCode(rawCode);
    if (!code) return null;
    const keep = String(name || '').trim().slice(0, 24) || (data ? data.name : '');
    save({ code, id: deriveId(code), name: keep, created: data?.created || today() });
    return data;
  },

  forget() {
    save(null);
  },

  onChange(fn) {
    listeners.add(fn);
  },
};
