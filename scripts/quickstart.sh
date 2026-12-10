#!/usr/bin/env bash
# EcomFlow Studio — Linux / macOS 一键启动脚本（Docker Compose）
# 用法：
#   bash scripts/quickstart.sh                  # 自动检测环境（SSH/Linux 服务器默认 0.0.0.0，本机桌面默认 127.0.0.1）
#   ECOMFLOW_LOCAL_PORT=8080 bash scripts/quickstart.sh
#   ECOMFLOW_BIND_HOST=0.0.0.0 bash scripts/quickstart.sh
set -euo pipefail

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo"

if ! command -v docker >/dev/null 2>&1; then
  echo "错误：未检测到 docker，请先安装 Docker Engine / Docker Desktop。" >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "错误：未检测到 docker compose v2 插件，请升级 Docker。" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "错误：Docker 守护进程未启动或当前用户无权限访问 Docker（Linux 可执行 sudo usermod -aG docker \$USER 后重登，或使用 sudo 运行）。" >&2
  exit 1
fi

# 自动加载根目录 .env（如存在），方便直接传入 AI API Key / ComfyUI 地址
if [[ -f "$repo/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$repo/.env"
  set +a
fi

port="${ECOMFLOW_LOCAL_PORT:-5173}"
if [[ -z "${ECOMFLOW_BIND_HOST:-}" ]]; then
  if [[ -n "${SSH_CONNECTION:-}" ]] || [[ "$(uname -s)" == "Linux" ]]; then
    bind_host="0.0.0.0"
  else
    bind_host="127.0.0.1"
  fi
else
  bind_host="$ECOMFLOW_BIND_HOST"
fi
export ECOMFLOW_LOCAL_PORT="$port"
export ECOMFLOW_BIND_HOST="$bind_host"

echo "[1/3] 校验并构建启动 EcomFlow Studio（监听 ${bind_host}:${port}）..."
if ! docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build --wait --wait-timeout 180 frontend arq_worker; then
  echo "" >&2
  echo "启动失败。常见排查建议：" >&2
  echo "  1. 若拉取镜像超时（国内服务器），请先在 /etc/docker/daemon.json 配置镜像加速器后重启 docker。" >&2
  echo "  2. 查看详细日志：docker compose -f docker-compose.yml -f docker-compose.local.yml logs --tail=80" >&2
  exit 1
fi

echo "[2/3] 确认默认品牌与排版模板已初始化..."
docker compose -f docker-compose.yml -f docker-compose.local.yml exec -T api python -m scripts.seed_defaults --if-empty >/dev/null || true

echo "[3/3] 探活检查..."
ready=$(curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/ready" || true)
echo "就绪状态：${ready:-检查失败，请查看容器日志}"

echo ""
echo "=============================================="
echo " EcomFlow Studio 已启动！"
echo " 本机访问：http://127.0.0.1:${port}"
if [[ "$bind_host" == "0.0.0.0" ]]; then
  lan_ip=$(hostname -I 2>/dev/null | awk '{print $1}' || ipconfig getifaddr en0 2>/dev/null || true)
  if [[ -n "$lan_ip" ]]; then
    echo " 局域网/服务器访问：http://${lan_ip}:${port}"
  fi
  echo " 注意：如使用云服务器，请在安全组/防火墙放行 TCP ${port} 端口。"
fi
echo " 首次打开页面请直接设置管理员密码，并在「设置与管理 → 引擎与模型」配置真实 AI Key 或 ComfyUI。"
echo "=============================================="
