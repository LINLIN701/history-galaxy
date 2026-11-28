/**
 * auth.js — 登录态
 *
 * 会话 token 存在 localStorage，请求时放进 Authorization 头。
 * 不用 cookie 的原因是跨域：前端在 github.io，服务在 workers.dev，
 * 第三方 cookie 在 Safari 和 Chrome 上都越来越不可靠，Bearer 头没有这个问题。
 *
 * 代价是 XSS 可窃取 token。这个站点没有第三方脚本、没有 eval、没有 innerHTML
 * 拼用户输入以外的东西，风险面很小；就算丢了，拿到的也只是「读自己的收藏」。
 */

import { AUTH_BASE } from './config.js?v=22';

const TOKEN_KEY = 'hg.token.v1';

let token = null;
let user = null;
/** idle | checking | in | out | offline */
let status = 'idle';
const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

function readToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(v) {
  try {
    if (v) localStorage.setItem(TOKEN_KEY, v);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 无痕模式：只在内存里活这一次会话 */
  }
}

async function api(path, opts = {}) {
  const res = await fetch(`${AUTH_BASE}${path}`, {
    ...opts,
    headers: {
      ...(opts.body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
  });
  return res;
}

export const auth = {
  /** 服务端有没有部署。没部署时登录入口不出现，功能照常。 */
  get configured() {
    return !!AUTH_BASE;
  },

  get user() {
    return user;
  },

  get signedIn() {
    return !!user;
  },

  get status() {
    return status;
  },

  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /** 首屏调用：有本地 token 就拿去验一次，无效就清掉 */
  async restore() {
    if (!AUTH_BASE) {
      status = 'offline';
      emit();
      return null;
    }
    token = readToken();
    if (!token) {
      status = 'out';
      emit();
      return null;
    }

    status = 'checking';
    emit();

    try {
      const res = await api('/me');
      if (res.ok) {
        user = await res.json();
        status = 'in';
      } else if (res.status === 401) {
        // token 失效或过期，清掉，当作未登录
        token = null;
        writeToken(null);
        user = null;
        status = 'out';
      } else {
        // 服务端出错：保留 token，下次再试，这一轮先当未登录
        status = 'out';
      }
    } catch {
      // 网络不通：同样保留 token，别因为一次断网就让用户重新登录
      status = 'offline';
    }

    emit();
    return user;
  },

  /** 跳去 Worker 走 OAuth。回来后落在 #/auth?token=... */
  login() {
    if (!AUTH_BASE) return false;
    location.href = `${AUTH_BASE}/login`;
    return true;
  },

  /**
   * 从 #/auth?token=xxx 接收会话。
   * token 在 fragment 里，浏览器不会把它发给任何服务器，也不进 Referer。
   */
  async acceptToken(raw) {
    if (!raw || !/^[0-9a-f]{64}$/i.test(raw)) return false;

    token = raw.toLowerCase();
    status = 'checking';
    emit();

    try {
      const res = await api('/me');
      if (!res.ok) {
        token = null;
        status = 'out';
        emit();
        return false;
      }
      user = await res.json();
      writeToken(token);
      status = 'in';
      emit();
      return true;
    } catch {
      token = null;
      status = 'offline';
      emit();
      return false;
    }
  },

  async signOut() {
    try {
      if (token) await api('/logout', { method: 'POST' });
    } catch {
      /* 服务端没响应也要在本地登出，否则用户会被卡住 */
    }
    token = null;
    user = null;
    writeToken(null);
    status = 'out';
    emit();
  },

  /** 拉云端收藏。失败返回 null，调用方保持本机数据不动。 */
  async pullFavorites() {
    if (!token) return null;
    try {
      const res = await api('/favorites');
      if (!res.ok) return null;
      const j = await res.json();
      return Array.isArray(j.ids) ? j.ids : null;
    } catch {
      return null;
    }
  },

  async pushFavorites(ids) {
    if (!token) return false;
    try {
      const res = await api('/favorites', {
        method: 'PUT',
        body: JSON.stringify({ ids }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },
};
