# 把服务端放到你自己的服务器上

这套东西解决三件事：**注册登录、跨设备同步、投稿收件箱**。它跑在一台普通 Ubuntu 服务器上，零第三方依赖，只用一个 SQLite 文件存数据。

## 它和现在线上版本的区别

| | 现在（GitHub Pages） | 部署后（你的服务器） |
|---|---|---|
| 数据存在哪 | 你的浏览器，换设备就没 | 服务器上的 `server/data/auth.db` |
| 账号 | 没有，只有本机恢复码 | 邮箱 + 密码注册登录 |
| 投稿 | 存本机，别人看不到 | 直接进服务器收件箱，审核后计分 |
| 收藏 | 本机 | 登录后跨设备同步 |

前端页面不用换：这个服务会同时托管 `web/` 和 `data/`，所以你访问服务器地址看到的就是完整网站。GitHub Pages 那份可以继续留着当镜像。

## 前置条件

- Ubuntu 22.04+，能 SSH 登录，有 sudo
- 一个域名解析到这台服务器（备案域名最好，用 IP 也能先跑起来）
- Node 22.5+（部署脚本会自动装）
- 80 端口没被占用；**不碰你小程序的任何端口和服务**

## 三步部署

把整个项目传到服务器，比如 `/srv/history-galaxy`：

```bash
# 本机执行（把 IP 换成你的服务器）
scp -r . root@124.224.231.120:/srv/history-galaxy
```

SSH 上服务器执行：

```bash
cd /srv/history-galaxy
sudo bash server/deploy.sh 你的域名.com
```

脚本做完这些事：
1. 装 Node 22（系统版本不够才装）
2. 生成随机 `ADMIN_KEY` 写进 `server/.env`
3. 建 systemd 服务，开机自启、崩了 3 秒重启
4. 在 nginx 加一个 `server` 块，只反代 API 路径，不动你小程序的配置
5. 装了 certbot 就提示申请 HTTPS

然后用浏览器打开 `https://你的域名.com/`，应该看到星图。

## 审核台

两个入口，都能用：

- **老审核台**（`web/admin.html`）：本机草稿导入、导出 JSON 合并进 `data/`。适合你一个人处理。
- **服务器收件箱**：别人投稿后，用管理员口令调接口读列表：

```bash
# 看待审列表
curl -H "X-Admin-Key: 你的ADMIN_KEY" https://你的域名.com/api/admin/submissions

# 通过一条并给 20 分
curl -X POST -H "X-Admin-Key: 你的ADMIN_KEY" -H 'content-type: application/json' \
  -d '{"state":"approved","points":20}' \
  https://你的域名.com/api/admin/submissions/投稿ID
```

`ADMIN_KEY` 在 `server/.env` 里。**重复点通过不会重复加分**——代码里做了判断，只有第一次从 pending 变 approved 才计分。

## 后端接口

| 路径 | 方法 | 说明 |
|---|---|---|
| `/api/register` | POST | 注册，返回 token |
| `/api/login` | POST | 邮箱密码登录 |
| `/api/submissions` | POST | 登录用户投稿 |
| `/api/submissions` | GET | 看自己的投稿 |
| `/api/admin/submissions` | GET | 管理员看全部（需 `X-Admin-Key`） |
| `/api/admin/submissions/:id` | POST | 通过/驳回（需 `X-Admin-Key`） |
| `/me` | GET | 当前用户与积分 |
| `/logout` | POST | 退出 |
| `/favorites` | GET/PUT | 收藏同步 |
| `/login` `/callback` | GET | GitHub OAuth（配了 client id 才可用） |

## 日常维护

```bash
# 看日志
journalctl -u history-galaxy -f

# 重启
sudo systemctl restart history-galaxy

# 备份数据库（直接拷文件，WAL 模式下先停服务或用 sqlite3 .backup）
sudo systemctl stop history-galaxy
cp server/data/auth.db ~/backup/auth-$(date +%F).db
sudo systemctl start history-galaxy
```

## 安全边界

- 密码用 PBKDF2-SHA256 12 万次加盐，库里只存哈希
- 会话 token 是 32 字节随机数，30 天过期
- CORS 只放行 `APP_ORIGIN` 白名单，同域部署时留空即可
- `ADMIN_KEY` 用 constant-time 比较（长度相同才比内容）
- 投稿 payload 上限 1.5MB，收藏 id 白名单过滤
- **没配 HTTPS 之前别在公网传密码**——部署脚本会提示 certbot

## 没做的

- 图片走 dataURL 存在投稿 payload 里，库会涨得快；量大了要改对象存储
- 没有邮件验证、找回密码（邮箱只是账号名，不验证所有权）
- 数据仍然只有 Git 里那一份是权威；审核通过只是计分和标记，条目还得合并进 `data/` 才是真正上线
