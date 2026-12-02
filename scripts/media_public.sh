#!/usr/bin/env bash
# 把本机图片目录临时公开成 https URL（Ozon 抓图要求）。
#
# 前提：本机只在内网、没有端口转发/证书。这个脚本用 SSH 反向隧道借一个公网
# https 入口，只暴露指定目录，不暴露 API/数据库。URL 每次重启都会变。
#
# 用法：scripts/media_public.sh [图片目录] [本地端口]
# 输出：最后一行是公网 https 基址（例如 https://xxxx.serveousercontent.com）
set -euo pipefail

DIR="${1:-/opt/ecomflow/media-public}"
PORT="${2:-8099}"

if [ ! -d "$DIR" ]; then
  echo "目录不存在: $DIR" >&2
  exit 1
fi

pkill -f "http.server $PORT" 2>/dev/null || true
pkill -f "serveo.net" 2>/dev/null || true
sleep 1

nohup python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$DIR" >/tmp/media-http.log 2>&1 &
sleep 1

nohup ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes \
  -N -R 80:localhost:"$PORT" serveo.net >/tmp/media-tunnel.log 2>&1 &

URL=""
for _ in $(seq 1 25); do
  URL=$(grep -Eo 'https://[a-z0-9.-]+\.serveousercontent\.com' /tmp/media-tunnel.log | head -1 || true)
  [ -n "$URL" ] && break
  sleep 1
done

if [ -z "$URL" ]; then
  echo "隧道没起来，看 /tmp/media-tunnel.log" >&2
  exit 1
fi

if curl -fsS -m 20 -o /dev/null "$URL/" 2>/dev/null || true; then :; fi
echo "$URL"
