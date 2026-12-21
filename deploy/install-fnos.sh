#!/bin/sh
# GlassDock · 飞牛 fnOS 一键部署脚本（SSH 中执行；数据默认放在 /vol1/1000/docker/glassdock）
#
# 用法（在项目源码目录内，任选其一）：
#   sudo sh deploy/install-fnos.sh
#   cd deploy && sudo sh install-fnos.sh
# 或（独立下载执行，脚本会自动下载源码并构建镜像）：
#   curl -fsSL https://raw.githubusercontent.com/YTHJ/Glass-dock/main/deploy/install-fnos.sh | sudo sh
#   wget -qO- https://raw.githubusercontent.com/YTHJ/Glass-dock/main/deploy/install-fnos.sh | sudo sh
#
# 可选环境变量：
#   GLASSDOCK_PORT=4004              对外端口（容器内固定 4004）
#   GLASSDOCK_DIR=...                管理目录（保存 docker-compose.yml，默认见下方）
#   GLASSDOCK_DATA=...               数据目录（挂载到容器 /data，默认 <管理目录>/data）
#   GLASSDOCK_SRC=/path/Glass-dock   使用本地源码构建（不下载）
#   GLASSDOCK_TARBALL_URL=...        自定义源码压缩包地址
#
# 说明：脚本会构建本地镜像 glassdock:latest 并启动容器 glassdock；
#       首次构建需拉取 node:22-alpine 基础镜像（应用本身零 npm 依赖，无需 npm install）。
set -eu

APP_NAME="glassdock"
IMAGE="glassdock:latest"
PORT="${GLASSDOCK_PORT:-4004}"
TARBALL_URL="${GLASSDOCK_TARBALL_URL:-https://codeload.github.com/YTHJ/Glass-dock/tar.gz/refs/heads/main}"

say() { printf '%s\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# ---------- 0. 管理目录（APP_DIR 决定数据与 compose 文件的位置） ----------
if [ -n "${GLASSDOCK_DIR:-}" ]; then
  APP_DIR="$GLASSDOCK_DIR"
elif [ -d /vol1/1000 ]; then
  # 飞牛 fnOS 默认存储空间：/vol1/1000（用户目录）；也可用 GLASSDOCK_DIR 自行指定
  APP_DIR="/vol1/1000/docker/glassdock"
elif [ -d /vol1 ]; then
  APP_DIR="/vol1/docker/glassdock"
else
  APP_DIR="/opt/glassdock"
fi
DATA_DIR="${GLASSDOCK_DATA:-$APP_DIR/data}"

# ---------- 1. root 权限 ----------
if [ "$(id -u)" != "0" ]; then
  if have sudo && [ -n "${0:-}" ] && [ -f "$0" ]; then
    say "需要 root 权限，正在使用 sudo 重新执行…"
    exec sudo sh "$0" "$@"
  fi
  die "需要 root 权限，请使用 sudo 运行本脚本"
fi

# ---------- 2. 定位或下载源码 ----------
fetch() { # fetch URL OUTFILE
  if have curl; then
    curl -fsSL --retry 3 --connect-timeout 20 -o "$2" "$1"
  elif have wget; then
    wget -q -O "$2" "$1"
  else
    die "需要 curl 或 wget 才能下载源码，请先安装其中之一"
  fi
}

SCRIPT_DIR=""
if [ -n "${0:-}" ] && [ -f "$0" ]; then
  SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
fi

SRC_DIR=""
TMP_DIR=""
cleanup() { [ -n "$TMP_DIR" ] && rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

if [ -n "${GLASSDOCK_SRC:-}" ]; then
  [ -f "$GLASSDOCK_SRC/server.js" ] || die "GLASSDOCK_SRC=$GLASSDOCK_SRC 不是有效的 GlassDock 源码目录（缺少 server.js）"
  SRC_DIR="$GLASSDOCK_SRC"
elif [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/../server.js" ]; then
  SRC_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
else
  TMP_DIR=$(mktemp -d 2>/dev/null || mktemp -d -t glassdock)
  say "正在下载 GlassDock 源码…"
  fetch "$TARBALL_URL" "$TMP_DIR/src.tar.gz" || die "源码下载失败，请检查网络后重试；也可先 git clone 仓库后在仓库目录内运行本脚本"
  tar -xzf "$TMP_DIR/src.tar.gz" -C "$TMP_DIR" || die "源码解压失败"
  for f in "$TMP_DIR"/*/server.js; do
    if [ -f "$f" ]; then SRC_DIR=$(dirname "$f"); break; fi
  done
  [ -n "$SRC_DIR" ] && [ -f "$SRC_DIR/server.js" ] || die "未在下载的压缩包中找到 server.js"
fi
say "源码目录：$SRC_DIR"

# ---------- 3. 检查 / 启动 Docker ----------
if ! have docker; then
  say "未检测到 Docker，尝试使用官方脚本（get.docker.com）自动安装…"
  say "（若自动安装失败，请在飞牛 fnOS 应用中心安装 Docker 后重新运行本脚本）"
  if have curl; then
    curl -fsSL https://get.docker.com | sh || die "Docker 自动安装失败，请在飞牛应用中心安装 Docker 后重试"
  elif have wget; then
    wget -qO- https://get.docker.com | sh || die "Docker 自动安装失败，请在飞牛应用中心安装 Docker 后重试"
  else
    die "未检测到 Docker，请在飞牛应用中心安装 Docker 后重试"
  fi
fi
if ! docker info >/dev/null 2>&1; then
  say "Docker 服务未运行，尝试启动…"
  if have systemctl; then systemctl enable --now docker >/dev/null 2>&1 || systemctl start docker >/dev/null 2>&1 || true; fi
  if ! docker info >/dev/null 2>&1 && have service; then service docker start >/dev/null 2>&1 || true; fi
  sleep 2
  docker info >/dev/null 2>&1 || die "Docker 服务未运行，请先在飞牛应用中心启动 Docker 后重试"
fi

# ---------- 4. 构建镜像 ----------
say "正在构建镜像 $IMAGE（首次需拉取 node:22-alpine 基础镜像，请耐心等待）…"
docker build -t "$IMAGE" "$SRC_DIR" || die "镜像构建失败，请查看上方日志（常见原因：无法访问 Docker Hub，请先为 Docker 配置镜像加速后重试）"

# ---------- 5. 准备目录并启动容器 ----------
mkdir -p "$APP_DIR" "$DATA_DIR"

cat > "$APP_DIR/docker-compose.yml" <<EOF
# GlassDock 管理用 Compose 文件（由安装脚本生成）
# 以后可用它管理容器：cd $APP_DIR && docker compose up -d / docker compose down
services:
  glassdock:
    image: $IMAGE
    container_name: $APP_NAME
    restart: unless-stopped
    ports:
      - "$PORT:4004"
    volumes:
      - "$DATA_DIR:/data"
    environment:
      - TZ=Asia/Shanghai
EOF

say "正在启动容器 $APP_NAME（端口 $PORT，数据目录 $DATA_DIR）…"
docker rm -f "$APP_NAME" >/dev/null 2>&1 || true
docker run -d \
  --name "$APP_NAME" \
  --restart unless-stopped \
  -p "$PORT:4004" \
  -v "$DATA_DIR:/data" \
  -e TZ=Asia/Shanghai \
  "$IMAGE" >/dev/null || die "容器启动失败（端口 $PORT 可能被占用，可改用 GLASSDOCK_PORT=4005 重试）。可执行 docker logs $APP_NAME 查看原因"

# ---------- 6. 等待服务就绪 ----------
say "等待服务就绪…"
OK=0
I=0
while [ "$I" -lt 40 ]; do
  if have curl && curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then OK=1; break; fi
  if have wget && wget -q -O /dev/null "http://127.0.0.1:$PORT/healthz" 2>/dev/null; then OK=1; break; fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$APP_NAME" 2>/dev/null || true)" != "true" ]; then
    docker logs --tail 30 "$APP_NAME" 2>/dev/null || true
    die "容器已退出，请查看上方日志"
  fi
  I=$((I + 1))
  sleep 1
done
[ "$OK" = "1" ] || say "提示：等待超时，服务可能仍在启动，请稍后访问或执行 docker logs $APP_NAME 查看日志"

# ---------- 7. 输出访问信息 ----------
lan_ip() {
  ip4=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -v '^127\.' | head -n 1 || true)
  if [ -z "$ip4" ] && have ip; then
    ip4=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)
  fi
  if [ -z "$ip4" ] && have ifconfig; then
    ip4=$(ifconfig 2>/dev/null | awk '/inet / { sub(/^.*inet (addr:)?/, ""); sub(/ .*$/, ""); if ($0 !~ /^127\./) { print; exit } }' || true)
  fi
  [ -n "$ip4" ] || ip4="<本机IP>"
  printf '%s' "$ip4"
}
LAN_IP=$(lan_ip)

cat <<EOF

================================================================
GlassDock 部署完成
  首页地址    : http://$LAN_IP:$PORT
  管理入口    : http://$LAN_IP:$PORT/admin  （首次访问会先设置管理密码）
  容器名称    : $APP_NAME
  数据目录    : $DATA_DIR  （备份 / 迁移请完整复制该目录）
  查看日志    : docker logs -f $APP_NAME
  重启服务    : docker restart $APP_NAME
  停止并删除  : docker stop $APP_NAME && docker rm $APP_NAME
  重置管理密码: 先 docker stop $APP_NAME，然后执行
                docker run --rm -v $DATA_DIR:/data $IMAGE node server.js --reset-admin
                完成后 docker start $APP_NAME
  Compose 文件: $APP_DIR/docker-compose.yml

如需 HTTPS / 域名访问，请用自己的反向代理（Nginx / Caddy / Lucky / 飞牛或群晖自带反代）
转发到本机 $PORT 端口即可；跳转去向后地址栏显示真实的目标网址。
================================================================
EOF
