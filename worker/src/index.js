/**
 * history-galaxy-auth — 登录与会话
 *
 * 为什么需要它：GitHub Pages 只能托管静态文件，没有服务端就换不到 OAuth token，
 * 也就没有「账号」这个东西。GitHub 官方把 device flow 定位给 CLI，浏览器直接
 * fetch 会被 CORS 拦，所以必须有一个能守住 client_secret 的地方。这个 Worker 就是。
 *
 * 它只做四件事：换 token、认人、发会话、同步收藏。
 * 它不代理任何 GitHub 写操作——提交条目仍然走 Issue / PR，那里有更严格的认证。
 *
 * 环境变量（wrangler secret put）：
 *   GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET
 * 普通变量（wrangler.toml [vars]）：
 *   SELF_ORIGIN  这个 Worker 自己的地址，如 https://history-galaxy-auth.xxx.workers.dev
 *   APP_ORIGIN   前端地址，逗号分隔，如 https://linlin701.github.io,http://127.0.0.1:8000
 */

const SESSION_DAYS = 30;
const STATE_MINUTES = 10;

/* ---------------- 小工具 ---------------- */

const nowISO = () => new Date().toISOString();

function addMinutes(m) {
  return new Date(Date.now() + m * 60000).toISOString();
}

function addDays(d) {
  return new Date(Date.now() + d * 86400000).toISOString();
}

/** 32 字节随机数转十六进制。会话 token 和 state 都用它。 */
function randomToken() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/* ---------------- 邮箱账号：只用 Web Crypto，不引第三方库 ---------------- */

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const fromB64url = (s) => Uint8Array.from(
  atob(String(s).replace(/-/g, '+').replace(/_/g, '/')),
  (c) => c.charCodeAt(0)
);

/** 12 万次 PBKDF2-SHA256。慢一点没关系，登录不是高频操作。 */
async function derivePassword(password, saltBytes) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 120000, hash: 'SHA-256' }, key, 256
  );
  return b64url(bits);
}

function newSalt() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return b;
}

/** 新建一个 30 天会话，GitHub 与邮箱账号共用同一张 sessions 表 */
async function issueSession(env, userId) {
  const token = randomToken();
  await env.DB.prepare(
    'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(token, userId, nowISO(), addDays(SESSION_DAYS)).run();
  return token;
}

function publicUser(row, token) {
  return {
    id: String(row.id),
    login: row.login,
    name: row.name || null,
    email: row.email || null,
    points: Number(row.points || 0),
    role: row.role || 'member',
    joined: row.created_at,
    token,
  };
}

function isAdmin(env, req) {
  const key = env.ADMIN_KEY;
  if (!key) return false;
  const got = req.headers.get('X-Admin-Key') || '';
  return got.length === key.length && got === key;
}

function allowedOrigins(env) {
  return String(env.APP_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * CORS。只回白名单里的 Origin——用 '*' 就等于允许任何站点拿用户的
 * Bearer token 来读收藏，虽然 token 在别人手里才算泄漏，但没必要开门。
 */
function corsHeaders(env, req) {
  const origin = req.headers.get('Origin') || '';
  const list = allowedOrigins(env);
  const ok = list.includes(origin);
  return {
    'access-control-allow-origin': ok ? origin : 'null',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function json(env, req, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...corsHeaders(env, req),
    },
  });
}

/** 从 Authorization 头里取会话 token */
function bearer(req) {
  const h = req.headers.get('Authorization') || '';
  const m = h.match(/^Bearer\s+([0-9a-f]{64})$/i);
  return m ? m[1].toLowerCase() : null;
}

async function currentUser(env, req) {
  const token = bearer(req);
  if (!token) return null;

  const row = await env.DB.prepare(
    `SELECT u.id, u.login, u.name, u.avatar, u.email, u.points, u.role, u.created_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ?`
  )
    .bind(token)
    .first();

  if (!row) return null;

  if (new Date(row.expires_at) < new Date()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }

  // 顺手记一次活跃时间，不阻塞响应
  await env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ?')
    .bind(nowISO(), row.id)
    .run()
    .catch(() => {});

  return {
    id: String(row.id),
    login: row.login,
    name: row.name || null,
    avatar: row.avatar || null,
    email: row.email || null,
    points: Number(row.points || 0),
    role: row.role || 'member',
    joined: row.created_at,
    token,
  };
}

/* ---------------- 路由 ---------------- */

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, req) });
    }

    try {
      // 邮箱账号：注册 / 登录，不需要 GitHub
      if (path === '/api/register' && req.method === 'POST') return await register(env, req);
      if (path === '/api/login' && req.method === 'POST') return await passwordLogin(env, req);

      // 投稿：登录用户写自己的，维护者用 ADMIN_KEY 读全部并裁决
      if (path === '/api/submissions' && req.method === 'POST') return await submit(env, req);
      if (path === '/api/submissions' && req.method === 'GET') return await mySubmissions(env, req);
      if (path === '/api/admin/submissions' && req.method === 'GET') return await adminList(env, req);
      if (path.startsWith('/api/admin/submissions/') && req.method === 'POST') {
        return await adminDecide(env, req, path.slice('/api/admin/submissions/'.length));
      }

      if (path === '/login' && req.method === 'GET') return await login(env, req);
      if (path === '/callback' && req.method === 'GET') return await callback(env, req, url);
      if (path === '/me' && req.method === 'GET') return await me(env, req);
      if (path === '/logout' && req.method === 'POST') return await logout(env, req);
      if (path === '/favorites' && req.method === 'GET') return await getFavorites(env, req);
      if (path === '/favorites' && req.method === 'PUT') return await putFavorites(env, req);
      if (path === '/' ) return json(env, req, { ok: true, service: 'history-galaxy-auth' });
    } catch (err) {
      return json(env, req, { error: 'internal', detail: String(err && err.message) }, 500);
    }

    return json(env, req, { error: 'not_found' }, 404);
  },
};

/* ---------------- 邮箱账号：注册 / 登录 ---------------- */

async function register(env, req) {
  const b = await req.json().catch(() => null);
  const email = String(b?.email || '').trim().toLowerCase();
  const password = String(b?.password || '');
  const name = String(b?.name || '').trim().slice(0, 24);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(env, req, { error: 'bad_email', detail: '邮箱格式不对' }, 400);
  }
  if (password.length < 8) {
    return json(env, req, { error: 'weak_password', detail: '密码至少 8 位' }, 400);
  }
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email = ? OR login = ?')
    .bind(email, email).first();
  if (exists) return json(env, req, { error: 'exists', detail: '这个邮箱已经注册过' }, 409);

  const salt = newSalt();
  const hash = await derivePassword(password, salt);
  const id = `u_${Array.from(crypto.getRandomValues(new Uint8Array(12)),
    (x) => x.toString(16).padStart(2, '0')).join('')}`;
  const display = name || email.split('@')[0];
  const ts = nowISO();
  await env.DB.prepare(
    `INSERT INTO users (id, login, name, email, pw_hash, pw_salt, points, role, created_at, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'member', ?, ?)`
  ).bind(id, email, display, email, hash, b64url(salt), ts, ts).run();

  const token = await issueSession(env, id);
  return json(env, req, {
    token,
    user: publicUser({ id, login: email, name: display, email, points: 0, role: 'member', created_at: ts }, token),
  });
}

async function passwordLogin(env, req) {
  const b = await req.json().catch(() => null);
  const email = String(b?.email || '').trim().toLowerCase();
  const password = String(b?.password || '');
  const row = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  // 没这个账号也算密码错：别告诉对方「邮箱不存在」
  if (!row || !row.pw_hash || !row.pw_salt) {
    return json(env, req, { error: 'invalid', detail: '邮箱或密码不对' }, 401);
  }
  const calc = await derivePassword(password, fromB64url(row.pw_salt));
  if (calc !== row.pw_hash) {
    return json(env, req, { error: 'invalid', detail: '邮箱或密码不对' }, 401);
  }
  const token = await issueSession(env, row.id);
  return json(env, req, { token, user: publicUser(row, token) });
}

/* ---------------- 投稿：用户写，维护者裁决 ---------------- */

const newSubId = () => `s_${Date.now().toString(36)}${Array.from(
  crypto.getRandomValues(new Uint8Array(4)), (x) => x.toString(16).padStart(2, '0')
).join('')}`;

async function submit(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json(env, req, { error: 'unauthorized', detail: '先登录再投稿' }, 401);

  const b = await req.json().catch(() => null);
  if (!b || typeof b !== 'object' || typeof b.title !== 'string' || !b.title.trim()) {
    return json(env, req, { error: 'bad_request', detail: '缺标题' }, 400);
  }
  if (!Number.isInteger(Number(b.year))) {
    return json(env, req, { error: 'bad_request', detail: '缺年份' }, 400);
  }
  if (!Array.isArray(b.categories) || !b.categories.length) {
    return json(env, req, { error: 'bad_request', detail: '至少选一个分类' }, 400);
  }
  const raw = JSON.stringify(b);
  if (raw.length > 1_500_000) {
    return json(env, req, { error: 'too_large', detail: '这条太大了，少放两张图' }, 413);
  }

  const id = newSubId();
  await env.DB.prepare(
    `INSERT INTO submissions (id, user_id, payload, state, created_at)
     VALUES (?, ?, ?, 'pending', ?)`
  ).bind(id, u.id, raw, nowISO()).run();
  return json(env, req, { ok: true, id, state: 'pending' });
}

async function mySubmissions(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json(env, req, { error: 'unauthorized' }, 401);
  const rows = await env.DB.prepare(
    `SELECT id, state, reason, points, created_at, decided_at, payload
       FROM submissions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`
  ).bind(u.id).all();
  return json(env, req, {
    items: (rows.results || []).map((r) => ({
      id: r.id, state: r.state, reason: r.reason, points: r.points,
      created_at: r.created_at, decided_at: r.decided_at,
      payload: JSON.parse(r.payload),
    })),
  });
}

async function adminList(env, req) {
  if (!isAdmin(env, req)) return json(env, req, { error: 'forbidden' }, 403);
  const rows = await env.DB.prepare(
    `SELECT s.id, s.user_id, s.state, s.reason, s.points, s.created_at, s.decided_at, s.payload,
            u.login, u.name, u.email
       FROM submissions s LEFT JOIN users u ON u.id = s.user_id
      ORDER BY CASE s.state WHEN 'pending' THEN 0 ELSE 1 END, s.created_at DESC
      LIMIT 200`
  ).all();
  return json(env, req, {
    items: (rows.results || []).map((r) => ({
      id: r.id, user_id: r.user_id, state: r.state, reason: r.reason, points: r.points,
      created_at: r.created_at, decided_at: r.decided_at,
      author: r.name || r.login || r.email || r.user_id,
      payload: JSON.parse(r.payload),
    })),
  });
}

async function adminDecide(env, req, id) {
  if (!isAdmin(env, req)) return json(env, req, { error: 'forbidden' }, 403);
  const row = await env.DB.prepare('SELECT * FROM submissions WHERE id = ?').bind(id).first();
  if (!row) return json(env, req, { error: 'not_found' }, 404);

  const b = await req.json().catch(() => null);
  const state = b?.state === 'approved' || b?.state === 'rejected' ? b.state : null;
  if (!state) return json(env, req, { error: 'bad_request', detail: 'state 要是 approved 或 rejected' }, 400);

  // 重复点「通过」不能重复加分：只有从非 approved 变成 approved 才计分
  const firstApproval = state === 'approved' && row.state !== 'approved';
  const p = JSON.parse(row.payload);
  const fallback = p.kind === 'fix' ? 20 : 10;
  const given = Number(b?.points);
  const points = firstApproval
    ? (Number.isFinite(given) ? Math.max(0, Math.min(100, Math.round(given))) : fallback)
    : Number(row.points || 0);

  await env.DB.prepare(
    'UPDATE submissions SET state = ?, reason = ?, points = ?, decided_at = ? WHERE id = ?'
  ).bind(state, String(b?.reason || '').slice(0, 500), points, nowISO(), id).run();

  if (firstApproval) {
    await env.DB.prepare('UPDATE users SET points = points + ? WHERE id = ?')
      .bind(points, row.user_id).run();
  }
  return json(env, req, { ok: true, id, state, points });
}

/* ---------------- 登录 ---------------- */

async function login(env, req) {
  if (!env.GITHUB_CLIENT_ID) {
    return json(env, req, { error: 'not_configured', detail: '缺 GITHUB_CLIENT_ID' }, 500);
  }

  const state = randomToken();

  // 清掉过期的，顺手做，不另设定时任务
  await env.DB.prepare('DELETE FROM states WHERE created_at < ?')
    .bind(addMinutes(-STATE_MINUTES))
    .run()
    .catch(() => {});

  await env.DB.prepare('INSERT INTO states (state, created_at) VALUES (?, ?)')
    .bind(state, nowISO())
    .run();

  const u = new URL('https://github.com/login/oauth/authorize');
  u.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  u.searchParams.set('redirect_uri', `${env.SELF_ORIGIN}/callback`);
  // 只要读公开资料。不申请 repo 权限——本站不代用户提交任何东西。
  u.searchParams.set('scope', 'read:user');
  u.searchParams.set('state', state);
  u.searchParams.set('allow_signup', 'true');

  return Response.redirect(u.toString(), 302);
}

async function callback(env, req, url) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const back = `${allowedOrigins(env)[0] || ''}/web/`;

  if (!code || !state) {
    return Response.redirect(`${back}#/login?error=missing`, 302);
  }

  // state 必须存在且未过期，用完即删——所以同一个 state 重放不了
  const row = await env.DB.prepare('SELECT created_at FROM states WHERE state = ?')
    .bind(state)
    .first();

  if (!row) return Response.redirect(`${back}#/login?error=state`, 302);
  await env.DB.prepare('DELETE FROM states WHERE state = ?').bind(state).run();

  if (new Date(row.created_at) < new Date(addMinutes(-STATE_MINUTES))) {
    return Response.redirect(`${back}#/login?error=expired`, 302);
  }

  // 用 code 换 access_token。这个 secret 只活在这个 Worker 里。
  const tr = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: `${env.SELF_ORIGIN}/callback`,
    }),
  });

  const tj = await tr.json().catch(() => ({}));
  if (!tj.access_token) {
    return Response.redirect(`${back}#/login?error=token`, 302);
  }

  const ur = await fetch('https://api.github.com/user', {
    headers: {
      authorization: `Bearer ${tj.access_token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'history-galaxy',
    },
  });

  if (!ur.ok) return Response.redirect(`${back}#/login?error=user`, 302);
  const gh = await ur.json();

  const id = String(gh.id);
  const login = gh.login;
  const name = gh.name || null;
  const avatar = gh.avatar_url || null;
  const ts = nowISO();

  // id 是主键，login 会变（用户可以改名），所以按 id 更新，login 只跟着刷新
  const existed = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();

  if (existed) {
    await env.DB.prepare('UPDATE users SET login = ?, name = ?, avatar = ?, last_seen = ? WHERE id = ?')
      .bind(login, name, avatar, ts, id)
      .run();
  } else {
    await env.DB.prepare(
      'INSERT INTO users (id, login, name, avatar, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(id, login, name, avatar, ts, ts)
      .run();
  }

  // 换完身份就把 GitHub token 丢掉：本站不需要替用户做任何 GitHub 操作，
  // 留着它只是多一个泄漏面。下面这行没有存储动作，就是让它随请求结束消失。
  const session = randomToken();
  await env.DB.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(session, id, ts, addDays(SESSION_DAYS))
    .run();

  // token 放在 fragment 里：浏览器不会把它发给任何服务器，也不会进 Referer。
  return Response.redirect(`${back}#/auth?token=${session}`, 302);
}

/* ---------------- 会话 ---------------- */

async function me(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json(env, req, { error: 'unauthorized' }, 401);
  const { token, ...rest } = u;
  return json(env, req, rest);
}

async function logout(env, req) {
  const token = bearer(req);
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
  }
  return json(env, req, { ok: true });
}

/* ---------------- 收藏同步 ---------------- */

async function getFavorites(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json(env, req, { error: 'unauthorized' }, 401);

  const { results } = await env.DB.prepare(
    'SELECT event_id FROM favorites WHERE user_id = ? ORDER BY created_at DESC'
  )
    .bind(u.id)
    .all();

  return json(env, req, { ids: (results || []).map((r) => r.event_id) });
}

/**
 * 整体覆盖，不做增量。
 * 收藏是一个几十条的小集合，整体写比维护「加一条 / 删一条」的两套逻辑更不容易错，
 * 也不会因为并发请求产生冲突状态。
 */
async function putFavorites(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json(env, req, { error: 'unauthorized' }, 401);

  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.ids)) {
    return json(env, req, { error: 'bad_request' }, 400);
  }

  // 只收长得像条目 id 的字符串，挡住把这里当任意存储用
  const ids = [...new Set(body.ids.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x)))].slice(0, 500);

  const ts = nowISO();
  const stmts = [env.DB.prepare('DELETE FROM favorites WHERE user_id = ?').bind(u.id)];
  for (const id of ids) {
    stmts.push(
      env.DB.prepare('INSERT INTO favorites (user_id, event_id, created_at) VALUES (?, ?, ?)').bind(u.id, id, ts)
    );
  }

  await env.DB.batch(stmts);
  return json(env, req, { ok: true, count: ids.length });
}
