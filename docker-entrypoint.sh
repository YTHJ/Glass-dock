#!/bin/sh
set -e

# GlassDock 容器入口：
#   1. 以 root 启动时先准备 /data 数据目录并修正挂载卷权限；
#   2. 通过 su-exec 降权为 node 用户运行应用（容器内服务始终非 root）。
# 若容器本身以非 root 用户启动（docker run --user ...），则直接执行命令。

DATA_DIR="${DATA_DIR:-/data}"
export DATA_DIR

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR" 2>/dev/null || true
  exec su-exec node "$@"
fi

exec "$@"
