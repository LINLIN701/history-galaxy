-- history-galaxy-auth 的库结构
-- 用 Cloudflare D1（免费额度：500 万读/天、10 万写/天，够到几万人）

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,          -- GitHub 数字 id，或邮箱账号的 u_xxxx
  login       TEXT UNIQUE NOT NULL,      -- GitHub 登录名 / 邮箱账号的 email
  name        TEXT,
  avatar      TEXT,
  email       TEXT UNIQUE,               -- 邮箱账号才有；GitHub 登录的为 NULL
  pw_hash     TEXT,                      -- PBKDF2-SHA256，base64url
  pw_salt     TEXT,                      -- 16 字节随机盐，base64url
  points      INTEGER NOT NULL DEFAULT 0,-- 通过审核后累加，驳回不加
  role        TEXT NOT NULL DEFAULT 'member', -- member / admin
  created_at  TEXT NOT NULL,
  last_seen   TEXT NOT NULL
);

-- 投稿收件箱。Web 表单直接写这里，审核台从这里读。
-- payload 是整条草稿（含图片 dataURL），通过后再由维护者导出、合并进 data/。
CREATE TABLE IF NOT EXISTS submissions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  payload     TEXT NOT NULL,
  state       TEXT NOT NULL DEFAULT 'pending', -- pending / approved / rejected
  reason      TEXT,
  points      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  decided_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_sub_user ON submissions(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sub_state ON submissions(state, created_at);

-- 会话。不存 GitHub 的 access_token：换完身份就丢掉，
-- 我们不需要替用户做任何 GitHub 操作，留着只是多一个泄漏面。
CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- OAuth state，防 CSRF。十分钟过期，用过即删。
CREATE TABLE IF NOT EXISTS states (
  state       TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL
);

-- 收藏：登录后在设备间同步。不登录时收藏只在本机 localStorage。
CREATE TABLE IF NOT EXISTS favorites (
  user_id     TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, event_id)
);
