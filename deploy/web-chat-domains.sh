#!/usr/bin/env bash
# 给网页聊天的自定义域名办证书，并写好 Nginx 配置。由 cron 每分钟运行一次，步骤见 docs/runbook/server.md
# 只管自己的 $CONF 和名字以 web-chat- 开头的证书，不动其他站点。续期由 certbot 自带的定时任务负责
set -euo pipefail
# cron 给的 PATH 里没有 nginx
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

PORT=${PORT:-3100}
ENV_FILE=${ENV_FILE:-/opt/serverless-bot/app.env}
CONF=${CONF:-/etc/nginx/conf.d/web-chat-domains.conf}
WEBROOT=${WEBROOT:-/var/www/web-chat-domains}
CERTS=${CERTS:-/etc/letsencrypt/live}
STATE=${STATE:-/var/lib/web-chat-domains}
# 办证书失败后隔多久再试：Let's Encrypt 每个域名每小时最多允许失败 5 次
RETRY_MINUTES=15
PER_RUN=5

mkdir -p "$WEBROOT" "$STATE"
exec 9>"$STATE/lock"
flock -n 9 || exit 0

secret=$(sed -n 's/^CRON_TICK_SECRET=//p' "$ENV_FILE" | tail -1)
# 密钥走标准输入，不出现在进程列表里
list=$(printf 'x-cron-tick-secret: %s\n' "$secret" | curl -fsS -m 20 -H @- "http://127.0.0.1:$PORT/api/internal/web-chat-domains")
# 名字超过 46 个字符时 Nginx 默认不认，会连累其他域名，程序里也不收
# 没收全就当没收到，免得把正在用的域名去掉
[ "$(tail -n 1 <<<"$list")" = end ] || { echo "域名列表不完整" >&2; exit 1; }
domains=$(sed '$d' <<<"$list" | grep -xE '[a-z0-9-]+(\.[a-z0-9-]+){2,}' | grep -xE '.{1,46}' || true)

has_cert() { [ -s "$CERTS/web-chat-$1/fullchain.pem" ]; }

render() {
  echo "# 由 web-chat-domains.sh 生成，改了会被覆盖"
  local d to
  for d in $domains; do
    to='return 404;'
    if has_cert "$d"; then to='return 301 https://$host$request_uri;'; fi
    cat <<NGINX
server {
    listen 80;
    server_name $d;
    location /.well-known/acme-challenge/ { root $WEBROOT; }
    location / { $to }
}
NGINX
    has_cert "$d" || continue
    # 只放行聊天页用到的地址，控制台不能从这里打开
    cat <<NGINX
server {
    listen 443 ssl;
    server_name $d;
    ssl_certificate     $CERTS/web-chat-$d/fullchain.pem;
    ssl_certificate_key $CERTS/web-chat-$d/privkey.pem;
    client_max_body_size 1m;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$remote_addr;
    location = / {
        rewrite ^ /chat/$d break;
        proxy_pass http://127.0.0.1:$PORT;
    }
    location ~ ^/(_next/static|api/webchat|api/reply-images)/ { proxy_pass http://127.0.0.1:$PORT; }
    location / { return 404; }
}
NGINX
  done
}

# 写好配置并重新加载；没有成功就放回原来的，下次再试，其他站点不受影响
apply() {
  render >"$STATE/new.conf"
  cmp -s "$STATE/new.conf" "$CONF" && return 0
  if [ -e "$CONF" ]; then cp -p "$CONF" "$STATE/old.conf"; else : >"$STATE/old.conf"; fi
  cat "$STATE/new.conf" >"$CONF"
  if ! { nginx -t && nginx -s reload; } 2>"$STATE/nginx.log"; then
    cat "$STATE/old.conf" >"$CONF"
    cat "$STATE/nginx.log" >&2
    return 1
  fi
}

apply

# 顺序打乱，免得一直办不成的排在前面，后面的轮不上
tried=0
for d in $(shuf <<<"$domains"); do
  if has_cert "$d"; then rm -f "$STATE/failed-$d"; continue; fi
  [ -z "$(find "$STATE" -name "failed-$d" -mmin "-$RETRY_MINUTES")" ] || continue
  [ "$tried" -lt "$PER_RUN" ] || break
  tried=$((tried + 1))
  if certbot certonly --webroot -w "$WEBROOT" -d "$d" --cert-name "web-chat-$d" --non-interactive --agree-tos --keep-until-expiring ${CERTBOT_ARGS:-} >"$STATE/certbot.log" 2>&1 9>&-; then
    echo "$d 的证书办好了"
  else
    touch "$STATE/failed-$d"
    echo "$d 的证书没有办成：" >&2
    tail -n 15 "$STATE/certbot.log" >&2
  fi
done
[ "$tried" -eq 0 ] || apply

# 不再使用的域名，等证书快要续期时再删，免得续期报错；期间换回来还能接着用
for dir in "$CERTS"/web-chat-*/; do
  [ -d "$dir" ] || continue
  name=$(basename "$dir")
  grep -qxF "${name#web-chat-}" <<<"$domains" && continue
  openssl x509 -checkend $((31 * 86400)) -noout -in "$dir/fullchain.pem" >/dev/null && continue
  certbot delete --cert-name "$name" --non-interactive >/dev/null 2>&1 9>&- || true
done
