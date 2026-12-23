#!/usr/bin/env bash
# 在服务器上部署、更新或退回 serverless-bot。步骤见 docs/runbook/server.md
#   sudo ./deploy.sh <镜像>       部署或更新；新版没有正常响应时自动退回
#   sudo ./deploy.sh --rollback   退回上一版
set -euo pipefail

NAME=${NAME:-serverless-bot}
PORT=${PORT:-3100}
ENV_FILE=${ENV_FILE:-/opt/serverless-bot/app.env}
MEMORY=${MEMORY:-320m}
PREVIOUS="$NAME-previous"

exists() { docker container inspect "$1" >/dev/null 2>&1; }

# 接口会查一次数据库，返回 200 说明程序和数据库都正常
healthy() {
  for _ in $(seq 45); do
    curl -fsS -m 10 -o /dev/null "http://127.0.0.1:$PORT/api/health" 2>/dev/null && return 0
    sleep 2
  done
  return 1
}

restore_previous() {
  exists "$PREVIOUS" || { echo "没有上一版可以退回" >&2; return 1; }
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker rename "$PREVIOUS" "$NAME"
  docker start "$NAME" >/dev/null
  healthy || { echo "上一版也没有正常响应，请看 docker logs $NAME" >&2; return 1; }
  echo "已退回 $(docker inspect -f '{{.Config.Image}}' "$NAME")"
}

[ $# -eq 1 ] || { sed -n '2,4p' "$0" >&2; exit 2; }
if [ "$1" = --rollback ]; then
  restore_previous
  exit
fi

IMAGE=$1
[ -r "$ENV_FILE" ] || { echo "读不到密钥文件 $ENV_FILE" >&2; exit 1; }
docker pull -q "$IMAGE"

# 专用网络：默认网桥上的其他容器能绕过 Nginx 直连，并伪造来源 IP
docker network inspect "$NAME" >/dev/null 2>&1 || docker network create "$NAME" >/dev/null

if exists "$NAME"; then
  docker rm -f "$PREVIOUS" >/dev/null 2>&1 || true
  # 先停旧版再起新版：小内存机器放不下两份
  docker stop -t 30 "$NAME" >/dev/null
  docker rename "$NAME" "$PREVIOUS"
fi

created=true
docker run -d --name "$NAME" \
  --network "$NAME" \
  --restart unless-stopped \
  --publish "127.0.0.1:$PORT:3000" \
  --env-file "$ENV_FILE" \
  --env TRUSTED_CLIENT_IP_HEADER=x-real-ip \
  --memory "$MEMORY" --memory-swap "$MEMORY" --pids-limit 200 \
  --read-only --tmpfs /tmp:size=16m --tmpfs /app/.next/cache:size=32m,uid=1000,gid=1000 \
  --cap-drop ALL --security-opt no-new-privileges \
  --log-opt max-size=10m --log-opt max-file=3 \
  "$IMAGE" >/dev/null || created=false

if $created && healthy; then
  echo "已部署 $IMAGE"
  exit
fi

echo "新版没有正常响应，最后的日志：" >&2
docker logs --tail 40 "$NAME" >&2 || true
if exists "$PREVIOUS"; then restore_previous; else docker rm -f "$NAME" >/dev/null 2>&1 || true; fi
exit 1
