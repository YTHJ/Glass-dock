#!/bin/sh
# GlassDock · 从最小化备份包恢复（.tar.gz → Docker 命名卷）
#
# 用法：
#   sh deploy/restore.sh <备份文件.tar.gz>
#
# 备份包只允许包含 data.json 与 secret.key（由 deploy/backup.sh 生成）。
# 恢复前会自动停止容器（如果正在运行），恢复完成后自动重新启动。
#
# 可选环境变量：
#   GLASSDOCK_VOLUME=glassdock-data   数据卷名称（不存在时会自动创建）
#   GLASSDOCK_IMAGE=glassdock:latest  执行解包的镜像（默认自动探测本机已安装的 GlassDock 镜像）
#   GLASSDOCK_CONTAINER=glassdock     容器名称（默认 glassdock）
set -eu

if [ "$#" -lt 1 ]; then
  printf '用法：sh deploy/restore.sh <备份文件.tar.gz>\n' >&2
  exit 1
fi

ARCHIVE="$1"
VOLUME="${GLASSDOCK_VOLUME:-glassdock-data}"
APP_NAME="${GLASSDOCK_CONTAINER:-glassdock}"

say() { printf '%s\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

have docker || die "未检测到 docker 命令，请在部署 GlassDock 的主机上执行"
docker info >/dev/null 2>&1 || die "Docker 服务未运行，或当前用户无权限（可尝试 sudo sh deploy/restore.sh <备份文件>）"
have tar || die "本机缺少 tar 命令，无法校验备份包"
[ -f "$ARCHIVE" ] || die "备份文件不存在：$ARCHIVE"

# 校验备份包：只允许 data.json 与 secret.key，且两者都必须存在
LIST=$(tar -tzf "$ARCHIVE" 2>/dev/null) || die "无法读取备份包（需要由 deploy/backup.sh 生成的 .tar.gz）：$ARCHIVE"
HAS_DATA=0
HAS_SECRET=0
while IFS= read -r entry; do
  case "$entry" in
    ./*) entry=${entry#./} ;;
  esac
  case "$entry" in
    "") continue ;;
    data.json) HAS_DATA=1 ;;
    secret.key) HAS_SECRET=1 ;;
    *) die "备份包包含不支持的条目：$entry（仅允许 data.json 与 secret.key）" ;;
  esac
done <<EOF
$LIST
EOF
[ "$HAS_DATA" = "1" ] && [ "$HAS_SECRET" = "1" ] || die "备份包必须同时包含 data.json 与 secret.key"

resolve_image() {
  if [ -n "${GLASSDOCK_IMAGE:-}" ]; then
    printf '%s' "$GLASSDOCK_IMAGE"
    return 0
  fi
  if docker inspect -f '{{.State.Running}}' "$APP_NAME" >/dev/null 2>&1; then
    img=$(docker inspect -f '{{.Config.Image}}' "$APP_NAME" 2>/dev/null || true)
    if [ -n "$img" ] && docker image inspect "$img" >/dev/null 2>&1; then
      printf '%s' "$img"
      return 0
    fi
  fi
  for img in glassdock:latest ghcr.io/ythj/glass-dock:latest glassdock:1.0.0 ghcr.io/ythj/glass-dock:1.0.0 glassdock:1.0.0-amd64 glassdock:1.0.0-arm64; do
    if docker image inspect "$img" >/dev/null 2>&1; then
      printf '%s' "$img"
      return 0
    fi
  done
  return 1
}

IMAGE=$(resolve_image) || die "未找到 GlassDock 镜像，请先部署 GlassDock，或通过 GLASSDOCK_IMAGE 指定镜像"

if ! docker volume inspect "$VOLUME" >/dev/null 2>&1; then
  say "数据卷 $VOLUME 不存在，正在创建…"
  docker volume create "$VOLUME" >/dev/null || die "创建数据卷 $VOLUME 失败"
fi

WAS_RUNNING=0
if [ "$(docker inspect -f '{{.State.Running}}' "$APP_NAME" 2>/dev/null || true)" = "true" ]; then
  WAS_RUNNING=1
  say "正在停止容器 $APP_NAME 后恢复…"
  docker stop "$APP_NAME" >/dev/null || die "停止容器 $APP_NAME 失败，请先手动停止后重试"
fi

finish() {
  if [ "$WAS_RUNNING" = "1" ]; then
    WAS_RUNNING=0
    if docker start "$APP_NAME" >/dev/null 2>&1; then
      return 0
    fi
    say "提示：容器 $APP_NAME 未能自动启动，请稍后执行 docker start $APP_NAME"
    return 1
  fi
  return 0
}
trap 'finish || true' EXIT INT TERM

docker run --rm -i --entrypoint tar -v "$VOLUME:/data" "$IMAGE" \
  -C /data -xzf - < "$ARCHIVE" || die "恢复失败：无法写入数据卷 $VOLUME"

say "已恢复 data.json 与 secret.key 到数据卷 $VOLUME"
if [ "$WAS_RUNNING" = "1" ]; then
  if finish; then say "完成：已重新启动容器 $APP_NAME"; fi
else
  say "完成。容器 $APP_NAME 当前未运行，需要时请执行 docker start $APP_NAME"
fi
