-- history-galaxy-auth 的库结构
-- 用 Cloudflare D1（免费额度：500 万读/天、10 万写/天，够到几万人）

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,          -- GitHub 的数字 id，永不变
  login       TEXT UNIQUE NOT NULL,      -- 登录名，会改，所以只作显示与匹配
  name        TEXT,
  avatar      TEXT,
  created_at  TEXT NOT NULL,
  last_seen   TEXT NOT NULL
);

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
