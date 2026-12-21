# GlassDock 运行镜像：Node.js 22 (Alpine)，零第三方依赖
FROM node:22-alpine

# su-exec：入口脚本以 root 修正 /data 挂载卷权限后，降权为 node 用户运行服务
# tzdata：让 TZ=Asia/Shanghai 等时区设置在 Alpine 中生效
RUN apk add --no-cache su-exec tzdata

ENV NODE_ENV=production \
    PORT=4004 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    TZ=Asia/Shanghai

WORKDIR /app

COPY package.json ./
COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY docker-entrypoint.sh /usr/local/bin/glassdock-entrypoint

RUN chmod 755 /usr/local/bin/glassdock-entrypoint \
    && chown -R node:node /app

EXPOSE 4004
VOLUME ["/data"]

LABEL org.opencontainers.image.title="GlassDock" \
      org.opencontainers.image.description="毛玻璃快捷按钮面板：全屏壁纸 + 毛玻璃 + 快捷按钮网格（每按钮 PIN / 免密记住 / 首页访问密码）" \
      org.opencontainers.image.source="https://github.com/YTHJ/Glass-dock" \
      org.opencontainers.image.version="1.0.0" \
      org.opencontainers.image.licenses="MIT"

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:4004/healthz || exit 1

ENTRYPOINT ["/usr/local/bin/glassdock-entrypoint"]
CMD ["node", "server.js"]
