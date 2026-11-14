# 生产部署指南

本文档面向把三石 AI 外贸工作台部署到客户生产环境的实施人员，覆盖
Linux 服务器、Windows 服务器与 Docker 三种方式。

---

## 1. 环境要求

| 项目 | 要求 |
|------|------|
| Node.js | **22 LTS**（≥ 20；含 npm） |
| 内存 | ≥ 2GB（容器并发多时建议 4GB+） |
| 磁盘 | ≥ 5GB（程序 1GB + 数据增长空间） |
| Docker | 可选；仅使用容器沙箱执行时需要 |
| 网络 | 需能访问所配置的模型服务 API 端点 |

## 2. 数据与安全须知

- **全部业务数据在 `data/` 目录**（数据库、配置、上传文件）。备份与迁移只需备份该目录。
- 模型 API 密钥加密存储在 `data/config/`，请确保服务器磁盘访问受控。
- 服务首次启动会自动创建空数据库并完成建表迁移，无需人工干预。
- **不要在程序运行时直接拷贝** `data/db/messages.db-wal` / `.db-shm` 文件（见 OPERATIONS.md 备份章节）。

## 3. 部署方式一：Linux（systemd）

```bash
# 1. 解压交付包
sudo mkdir -p /opt/sanshi-ai && sudo tar -xzf sanshi-ai-delivery.tar.gz -C /opt/sanshi-ai --strip-components=1
cd /opt/sanshi-ai

# 2. 安装依赖（使用预编译二进制，无需编译工具链）
npm ci

# 3. 配置
cp .env.example .env && vim .env   # 至少设置 WEB_PORT、PUBLIC_BASE_URL

# 4. 验证启动
npm start
curl -fsS http://127.0.0.1:3000/api/health   # 期望 {"status":"healthy",...}

# 5. 注册 systemd 服务（开机自启 + 崩溃自动拉起）
sudo tee /etc/systemd/system/sanshi-ai.service > /dev/null <<'EOF'
[Unit]
Description=Sanshi AI Trade Workbench
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/sanshi-ai
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=5
User=sanshi

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now sanshi-ai
```

## 4. 部署方式二：Windows 服务器

1. 解压交付包到如 `C:\sanshi-ai`
2. 安装 Node.js 22 LTS
3. 双击 `启动.bat`（首次会自动安装依赖）或手动：

```powershell
cd C:\sanshi-ai
npm ci
npm start
```

长期运行建议用 **nssm** 注册为 Windows 服务：

```powershell
nssm install SanshiAI "C:\Program Files\nodejs\node.exe" "dist\index.js"
nssm set SanshiAI AppDirectory "C:\sanshi-ai"
nssm set SanshiAI AppEnvironmentExtra WEB_PORT=3000
nssm start SanshiAI
```

## 5. 部署方式三：Docker Compose

```bash
cp .env.example .env   # 按需修改后
docker compose up -d
curl -fsS http://127.0.0.1:3000/api/health
```

`data/` 通过命名卷持久化，升级时数据不丢失（见 OPERATIONS.md）。

## 6. 反向代理（HTTPS）

生产环境建议前置 Nginx：

```nginx
server {
    listen 443 ssl;
    server_name your-domain.example.com;
    ssl_certificate     /etc/nginx/ssl/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;      # WebSocket（实时输出必需）
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 3600s;                     # 长任务流式响应
    }
}
```

并在 `.env` 中设置 `TRUST_PROXY=true` 与 `PUBLIC_BASE_URL=https://your-domain.example.com`。

## 7. 首次启动检查清单

- [ ] `/api/health` 返回 healthy
- [ ] 浏览器打开 `http://<host>:<port>/setup` 创建管理员
- [ ] 系统设置 → 模型服务：填入 Provider 地址与密钥
- [ ] 发起一次对话，确认 AI 正常回复
- [ ] （如需容器执行）安装 Docker 并确认 `docker info` 可用
- [ ] （如需消息渠道）在渠道页面接入并测试收发
- [ ] 配置备份计划（OPERATIONS.md）

## 8. 常见部署问题

| 现象 | 处理 |
|------|------|
| `npm ci` 报 node-gyp / Visual Studio 错误 | 删除 node_modules 后重试（走预编译二进制）；仍失败则安装 Node 22 LTS 与 Build Tools |
| 端口被占用 | 修改 `.env` 中 `WEB_PORT` |
| 容器任务失败 | 确认 Docker 已启动、镜像可拉取；无 Docker 时 Web 会话仍可用 |
| 反代后登录跳转异常 | 确认 `PUBLIC_BASE_URL`、`TRUST_PROXY=true` 已设置 |
