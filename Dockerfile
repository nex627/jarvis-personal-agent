# 三石 AI 外贸工作台 · 主服务镜像
# 用法：docker compose up -d（见 docker-compose.yml）
FROM node:22-slim AS base
WORKDIR /app
ENV NODE_ENV=production

# 依赖层（利用缓存）
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# 程序层（已编译产物 + 前端静态资源 + 配置模板）
COPY dist ./dist
COPY web/dist ./web/dist
COPY shared ./shared
COPY config ./config
COPY mcp-servers ./mcp-servers
COPY package.json ./

EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node", "dist/index.js"]
