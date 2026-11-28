# 登录服务（Cloudflare Worker）

> 想要部署在自己服务器上（不需要 Cloudflare 账号），用 `server/README.md` 那份——
> Node 22 + SQLite，零依赖，接口与这里完全一致。

一个约 300 行的 Worker，只做四件事：换 OAuth token、认人、发会话、同步收藏。
**不代理任何 GitHub 写操作**——提交条目仍然走 Issue / PR，那里有更严格的认证。

> **当前状态：已实现，尚未部署。** `web/js/config.js` 的 `AUTH_BASE` 是空的，
> 所以线上站点没有登录入口，收藏只存本机。部署前不必改前端任何代码。
> 为什么这个服务存在、边界在哪、什么时候该推翻它，见 `docs/decisions/ADR-005-登录与收藏同步.md`。

## 部署（一次性，约 10 分钟，全程 0 元）

```bash
# 1. 注册 https://dash.cloudflare.com/sign-up （免费，无需信用卡）

# 2. 装 wrangler 并登录（会开浏览器让你点授权）
npm i -g wrangler
wrangler login

# 3. 建库
cd worker
wrangler d1 create history-galaxy
#    → 把返回的 database_id 填进 wrangler.toml

# 4. 建表
wrangler d1 execute history-galaxy --remote --file=./schema.sql

# 5. 写两个密钥（在 GitHub 建 OAuth App 后拿到，见下）
wrangler secret put GITHUB_CLIENT_ID
wrangler secret put GITHUB_CLIENT_SECRET

# 6. 填 wrangler.toml 里的 SELF_ORIGIN（第 7 步 wrangler 会告你地址）
#    然后部署
wrangler deploy
```

## 建 GitHub OAuth App

https://github.com/settings/developers → New OAuth App

| 字段 | 值 |
|---|---|
| Application name | 历史银河 |
| Homepage URL | https://linlin701.github.io/history-galaxy/ |
| Authorization callback URL | `https://history-galaxy-auth.<你的子域>.workers.dev/callback` |

建完拿 `Client ID`，再点 `Generate a new client secret` 拿密钥。
**密钥只填进 `wrangler secret put`，不要写进任何提交到仓库的文件。**

## 部署完还要做一件事

把 Worker 地址填进 `web/js/config.js` 的 `AUTH_BASE`，然后推送一次前端。

没填之前的效果是：顶栏的「登记」按钮根本不出现（不是点了报错）——`auth.configured` 为假，
登录入口整体隐藏；「我的观测台」里写「登录服务尚未启用，本机记录照常可用」，其余功能完全不受影响。

## 免费额度

| 项 | 免费额度 | 够多少人 |
|---|---|---|
| Workers 请求 | 10 万/天 | 每天几万次登录校验 |
| D1 读 | 500 万行/天 | 几万人 |
| D1 写 | 10 万行/天 | 每天几千次收藏同步 |

## 这个服务不做什么

- **不存 GitHub 的 access_token。** 换完身份就丢掉，本站不需要替用户做任何 GitHub 操作。
- **不存邮箱、不存 IP、不存 UA。** 表里只有 GitHub id、登录名、显示名、头像地址、时间戳。
- **不发放写权限。** 会话只能读自己的收藏、写自己的收藏。条目数据只能改 `events.json`，那要走 PR。
- **不做找回密码。** 没有密码。
