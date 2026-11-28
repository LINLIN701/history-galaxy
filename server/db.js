/**
 * D1 兼容层 —— 让 worker/src/index.js 原封不动跑在 Node 22+ 上。
 *
 * Worker 里用的是 Cloudflare D1 的 API：
 *   env.DB.prepare(sql).bind(...args).first() / .all() / .run()
 *   env.DB.batch([stmt, ...])
 * 这里用 Node 22 内置的 node:sqlite 实现同一组接口，业务代码一行都不用改。
 *
 * 为什么不引 better-sqlite3：那是原生模块，服务器上要装编译工具链；
 * node:sqlite 是 Node 自带的，部署只需装一个 Node。
 *
 * 要求：Node >= 22.5（node:sqlite 从 22.5 起可用）。
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** 把一行 null-prototype 对象转成普通对象，JSON.stringify 行为一致 */
function plain(row) {
  if (!row) return null;
  return { ...row };
}

class D1Statement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.args = [];
  }

  bind(...args) {
    this.args = args.map((v) => {
      // D1 会自动把 undefined 当 null；node:sqlite 会直接报错
      if (v === undefined) return null;
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (typeof v === 'bigint') return Number(v);
      return v;
    });
    return this;
  }

  async first() {
    return plain(this.db.prepare(this.sql).get(...this.args));
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.args).map(plain) };
  }

  async run() {
    const info = this.db.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
  }

  /** 有些调用点会写 .run().catch(() => {})，所以 run 必须是 Promise —— 上面已是 async */
}

class D1Database {
  constructor(db) {
    this.db = db;
  }

  prepare(sql) {
    return new D1Statement(this.db, sql);
  }

  /** 事务里顺序执行，任一条抛错整体回滚 */
  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      const out = [];
      for (const s of stmts) {
        out.push(this.db.prepare(s.sql).run(...s.args));
      }
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  close() {
    this.db.close();
  }
}

/**
 * 打开数据库并建表。schema 直接复用 worker/schema.sql（纯 SQLite 语法）。
 * @param {string} file 数据库文件路径，如 /srv/history-galaxy/data/auth.db
 * @param {string} schemaPath schema.sql 路径
 */
export function openDB(file, schemaPath) {
  const abs = resolve(file);
  mkdirSync(dirname(abs), { recursive: true });
  const native = new DatabaseSync(abs);
  // WAL：投稿和审核可能同时写，避免 "database is locked"
  native.exec('PRAGMA journal_mode = WAL');
  native.exec('PRAGMA busy_timeout = 5000');
  native.exec('PRAGMA foreign_keys = ON');
  native.exec('PRAGMA synchronous = NORMAL');

  native.exec(readFileSync(schemaPath, 'utf8'));

  return new D1Database(native);
}
