# 零依赖，所以没有 npm install 这一层 —— 构建 5 秒，镜像约 60MB
FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY *.mjs ./
COPY public ./public

ENV NODE_ENV=production
ENV PORT=8899

# .env 不打进镜像：用 docker run --env-file .env 注入。
# 密钥进了镜像层，等于进了所有拉过镜像的人手里。
EXPOSE 8899
CMD ["node", "server.mjs"]
