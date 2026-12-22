#!/bin/sh
# GlassDock · 最小化数据备份（Docker 命名卷 → 单个 .tar.gz）
#
# 只备份 /data/data.json 与 /data/secret.key 两个文件（约几 KB，需成对保留）；
# 壁纸不包含在内（Bing 每日壁纸会自动重新下载，自定义壁纸恢复后重新上传即可）。
#
# 用法：
#   sh deploy/backup.sh                      # 生成 glassdock-backup-YYYYmmdd-HHMMSS.tar.gz
#   sh deploy/backup.sh /path/my-backup.tar.gz
#
# 可选环境变量：
#   GLASSDOCK_VOLUME=glassdock-data   数据卷名称（默认 glassdock-data）
#   GLASSDOCK_IMAGE=glassdock:latest  执行打包的镜像（默认自动探测本机已安装的 GlassDock 镜像）
#   GLASSDOCK_CONTAINER=glassdock     容器名称（用于自动探测容器所用镜像）
#
# 恢复：sh deploy/restore.sh <备份文件.tar.gz>
set -eu

VOLUME="${GLASSDOCK_VOLUME:-glassdock-data}"
APP_NAME="${GLASSDOCK_CONTAINER:-glassdock}"
OUT="${1:-glassdock-backup-$(date +%Y%m%d-%H%M%S).tar.gz}"

say() { printf '%s\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

have docker || die "未检测到 docker 命令，请在部署 GlassDock 的主机上执行"
docker info >/dev/null 2>&1 || die "Docker 服务未运行，或当前用户无权限（可尝试 sudo sh deploy/backup.sh）"

# 选择可用于执行 tar 的 GlassDock 镜像（镜像内含 busybox tar）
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

docker volume inspect "$VOLUME" >/dev/null 2>&1 || die "数据卷 $VOLUME 不存在（可用 GLASSDOCK_VOLUME 指定已部署的数据卷名）"

if ! docker run --rm --entrypoint sh -v "$VOLUME:/data:ro" "$IMAGE" \
  -c '[ -f /data/data.json ] && [ -f /data/secret.key ]' >/dev/null 2>&1; then
  die "数据卷 $VOLUME 中缺少 data.json 或 secret.key（请先启动 GlassDock 并完成初始化后再备份）"
fi

umask 077
TMP_OUT="$OUT.tmp.$$"
cleanup() { rm -f "$TMP_OUT"; }
trap cleanup EXIT INT TERM

docker run --rm --entrypoint tar -v "$VOLUME:/data:ro" "$IMAGE" \
  -C /data -czf - data.json secret.key > "$TMP_OUT" || die "备份失败（请确认目标路径可写且磁盘空间充足）"
mv "$TMP_OUT" "$OUT" || die "无法写入备份文件：$OUT"

SIZE=$(wc -c < "$OUT" | tr -d ' ')
say "备份完成：$OUT（$SIZE 字节，仅含 data.json + secret.key）"
say "恢复命令：sh deploy/restore.sh $OUT"
