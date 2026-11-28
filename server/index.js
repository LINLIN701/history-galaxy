/**
 * history-galaxy 服务端 —— 跑在Node 22+ 上，零第三方依赖。
 *
 * 它做两件事：
 *   1. 把 worker/src/index.js 的 fetch(req, env) 原样接进来（注册/登录/投稿/审核/收藏）
 *   2. 同域托管 web/ 与 data/ 静态文件，于是浏览器里 `AUTH_BASE` 留空也能用
 *
 * 为什么同域：GitHub Pages 是另一个域，要配 CORS 和 token 跨域；
 * 同一台服务器同时发页面和接口，浏览器天然同源，少一整类麻烦。
 *
 * 启动：
 *   node server/index.js
 * 环境变量（可写进 server/.env）：
 *   PORT=8787                监听端口
 *   HOST=0.0.0.0             监听地址
 *   ADMIN_KEY=一串随机字符    审核台口令，必填才开放审核接口
 *   APP_ORIGIN=              CORS 白名单，同域时留空即可
 *   SELF_ORIGIN=             本服务对外地址，GitHub OAuth 才需要
 *   GITHUB_CLIENT_ID=        GitHub 登录，不需要就留空
 *   GITHUB_CLIENT_SECRET=
 */

import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDB } from './db.js';
import worker from '../worker/src/index.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(HERE, '..');

/* ---------- .env：手写解析，不引 dotenv ---------- */
function loadEnv() {
  const f = resolve(HERE, '.env');
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 0) continue;
    const k = s.slice(0, i).trim();
    const v = s.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (k && process.env[k] === undefined) process.env[k] = v;
  }
}
loadEnv();

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const DB_FILE = resolve(HERE, 'data', 'auth.db');
const SCHEMA = resolve(ROOT, 'worker', 'schema.sql');

const DB = openDB(DB_FILE, SCHEMA);
const ENV = {
  DB,
  ADMIN_KEY: process.env.ADMIN_KEY || '',
  APP_ORIGIN: process.env.APP_ORIGIN || '',
  SELF_ORIGIN: process.env.SELF_ORIGIN || '',
  GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID || '',
  GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET || '',
};

/* ---------- Node 请求 → Web Request ---------- */
function toWebRequest(req) {
  const host = req.headers.host || `localhost:${PORT}`;
  const url = `http://${host}${req.url}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v != null) headers.set(k, v);
  }
  const method = req.method || 'GET';
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    // Node 的 IncomingMessage 是流；转成 Web Request 需要 duplex:'half'
    init.duplex = 'half';
    init.body = req;
  }
  return new Request(url, init);
}

async function sendWebResponse(res, web) {
  const headers = {};
  web.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(web.status, headers);
  if (web.body) {
    const buf = Buffer.from(await web.arrayBuffer());
    res.end(buf);
  } else {
    res.end();
  }
}

/* ---------- 静态文件 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

/**
 * URL 前缀 → 磁盘目录。
 * /         → web/（首页 index.html）
 * /data/    → data/（条目 JSON、图片）
 * 只放行这两个根，且必须落在 ROOT 内，挡住 ../ 穿越。
 */
function staticTarget(pathname) {
  let p = decodeURIComponent(pathname);
  if (p === '/' || p === '') p = '/index.html';
  const clean = normalize(p).replace(/^(\.\.[/\\])+/, '');
  let file;
  if (clean.startsWith('/data/') || clean === '/data') {
    file = resolve(ROOT, '.' + clean);
  } else {
    file = resolve(ROOT, 'web', '.' + clean);
  }
  if (!file.startsWith(ROOT + '/') && file !== ROOT) return null;
  return file;
}

function serveStatic(req, res, pathname) {
  let file = staticTarget(pathname);
  if (!file || !existsSync(file)) {
    // SPA 风格：不存在的路径回首页，让 hash 路由自己处理
    file = resolve(ROOT, 'web', 'index.html');
  }
  try {
    if (statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) throw new Error('not found');
    const ext = extname(file).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404');
  }
}

/* ---------- 主服务 ---------- */
const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  // 先看是不是 API：交给原 Worker 代码，一个字不改
  const isApi = path === '/api' || path.startsWith('/api/')
    || ['/login', '/callback', '/me', '/logout', '/favorites'].includes(path);
  if (isApi) {
    try {
      const webReq = toWebRequest(req);
      const webRes = await worker.fetch(webReq, ENV);
      return await sendWebResponse(res, webRes);
    } catch (err) {
      console.error('[api]', err);
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'internal', detail: String(err && err.message) }));
    }
  }

  // 其余当静态文件
  return serveStatic(req, res, url.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`history-galaxy 已启动：http://${HOST}:${PORT}`);
  console.log(`数据库：${DB_FILE}`);
  console.log(`审核接口：${ENV.ADMIN_KEY ? '已开放（ADMIN_KEY 已设置）' : '未开放（没设 ADMIN_KEY）'}`);
});

function shutdown() {
  server.close(() => { DB.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
