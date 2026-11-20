# sanshi-base · 三施智能底座服务镜像（DEV）
#
# 注意：实例根目录那份 Dockerfile 是从 D:/dev/waimao 复制来的「外贸主站」镜像，
#       跑的是 dist/index.js:3000，与本底座无关，请勿用它构建底座。
#       底座一律用本文件：docker compose up -d --build
#
# 零第三方依赖，不需要 npm install；node:sqlite 由 Node 自带（22.5+ 实验特性）。
# ─── 阶段 1：构建前端（happyclaw React 前端 + 三施业务层页面）───────────────
# 在容器里编译而不是「主机先 build 再 COPY dist」，是为了让
# `docker compose up -d --build` 一条命令就能从源码到可运行，不依赖主机 node 环境。
FROM node:22-slim AS web-build
WORKDIR /build
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --shamefully-hoist
COPY web/ ./
RUN pnpm build

# ─── 阶段 2：底座运行时 ────────────────────────────────────────────────────
FROM node:22.22.3-slim
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    MOCK_MODE=normal \
    SECRETS_FILE=off

COPY package.json ./
COPY config ./config
COPY sql ./sql
COPY scripts/verify-mock.mjs ./scripts/verify-mock.mjs
COPY scripts/seed-dev.mjs ./scripts/seed-dev.mjs
COPY scripts/seed-console.mjs ./scripts/seed-console.mjs
COPY base-server ./base-server
# 智能应用工厂的视图配方（canonical，不含 Odoo 厂商字段）。
# 缺了这条，factory.mjs 在容器里读到空配方目录，工厂端点全空 —— 别删。
COPY recipes ./recipes
COPY console ./console
# 前端产物（阶段 1 的 dist）。base-server 启动时若发现 /app/web/dist 存在，
# 就把它当主站（SPA + 路由回退），console/ 退为兜底演示壳。
COPY --from=web-build /build/dist ./web/dist
COPY docker/entrypoint.sh ./docker/entrypoint.sh

RUN mkdir -p /app/data/mock

# 只挂数据卷：mock 库、后续真实库都在卷里，绝不打进镜像
VOLUME ["/app/data"]
EXPOSE 8787

# 首次启动自动生成 mock 库；已有数据一律复用，不覆盖
ENTRYPOINT ["/bin/sh", "/app/docker/entrypoint.sh"]
