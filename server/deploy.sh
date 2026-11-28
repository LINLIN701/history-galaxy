#!/usr/bin/env bash
# history-galaxy 服务端一键部署（Ubuntu 22.04+）
#
# 用法：把整个项目传到服务器，例如 /srv/history-galaxy，然后：
#   cd /srv/history-galaxy
#   sudo bash server/deploy.sh 你的域名.com
#
# 它会做：
#   1. 装 Node 22（如果系统自带的版本不够）
#   2. 生成随机 ADMIN_KEY 写进 server/.env
#   3. 建 systemd 服务，开机自启、崩了自动重启
#   4. 用 nginx 把域名的 /api /me /favorites 反代到本机端口，其余走静态
#   5. 有 certbot 就顺手申请 HTTPS 证书
#
# 不会动你小程序的服务：只在 nginx 里加一个 server 块，监听 80，
# 不碰已有 listen、不碰已有 location。

set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then
  echo "用法: sudo bash server/deploy.sh 你的域名.com"
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE="history-galaxy"
PORT="${HG_PORT:-8787}"

echo "==> 1/5 检查 Node"
NEED_NODE=0
if command -v node >/dev/null 2>&1; then
  V="$(node -p 'process.versions.node.split(".")[0]')"
  echo "    当前 Node $(node -v)"
  [ "$V" -lt 22 ] && NEED_NODE=1
else
  NEED_NODE=1
fi
if [ "$NEED_NODE" -eq 1 ]; then
  echo "    安装 Node 22..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(':memory:').close()" 2>/dev/null \
  || { echo "    node:sqlite 不可用，需要 Node >= 22.5"; exit 1; }

echo "==> 2/5 配置环境变量"
ENVF="$ROOT/server/.env"
if [ ! -f "$ENVF" ]; then
  KEY="$(openssl rand -hex 24)"
  cat > "$ENVF" <<EOF
PORT=$PORT
HOST=127.0.0.1
ADMIN_KEY=$KEY
APP_ORIGIN=
SELF_ORIGIN=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
EOF
  chmod 600 "$ENVF"
  echo "    审核口令已生成到 $ENVF（请保存，审核台要用）"
else
  echo "    已有 $ENVF，不覆盖"
fi
mkdir -p "$ROOT/server/data"

echo "==> 3/5 注册 systemd 服务"
cat > /etc/systemd/system/$SERVICE.service <<EOF
[Unit]
Description=History Galaxy Server
After=network.target

[Service]
Type=simple
WorkingDirectory=$ROOT
EnvironmentFile=$ROOT/server/.env
ExecStart=$(command -v node) $ROOT/server/index.js
Restart=always
RestartSec=3
User=root

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now $SERVICE
sleep 2
systemctl is-active --quiet $SERVICE \
  || { echo "    服务没起来，看日志：journalctl -u $SERVICE -n 50"; exit 1; }
echo "    服务已运行"

echo "==> 4/5 配置 nginx"
if command -v nginx >/dev/null 2>&1; then
  NGX="/etc/nginx/conf.d/history-galaxy.conf"
  cat > "$NGX" <<EOF
server {
    listen 80;
    server_name $DOMAIN;

    client_max_body_size 8m;

    location ~ ^/(api/|login\$|callback\$|me\$|logout\$|favorites\$) {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location / {
        root $ROOT/web;
        try_files \$uri \$uri/ /index.html;
    }

    location /data/ {
        alias $ROOT/data/;
    }
}
EOF
  nginx -t && systemctl reload nginx
  echo "    nginx 已配置：$DOMAIN"
else
  echo "    没装 nginx，跳过。可先用 http://服务器IP:$PORT 访问（需自行放行端口）"
fi

echo "==> 5/5 HTTPS（可选）"
if command -v certbot >/dev/null 2>&1; then
  echo "    检测到 certbot，执行：certbot --nginx -d $DOMAIN"
  echo "    （证书要域名已解析到本机，没解析就先跳过）"
else
  echo "    没装 certbot。以后要 HTTPS：apt install certbot python3-certbot-nginx && certbot --nginx -d $DOMAIN"
fi

echo
echo "完成。打开 https://$DOMAIN/ 看看。"
echo "审核口令在 $ROOT/server/.env 的 ADMIN_KEY。"
echo "日志：journalctl -u $SERVICE -f"
