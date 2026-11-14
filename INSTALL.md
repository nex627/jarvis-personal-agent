# 安装指南（5 分钟上手）

面向首次接触本产品的用户，从解压到跑起来。

---

## 前置准备

1. **Node.js 22 LTS**：https://nodejs.org 下载 LTS 安装包，一路下一步
2. 验证：打开终端（Windows: `Win+R` 输入 `cmd`）执行

```bash
node --version    # 应显示 v22.x.x
npm --version
```

## 安装

**Windows**：解压交付包，进入目录，双击 **`启动.bat`** —— 首次运行自动安装依赖并启动，完成后自动打开浏览器。

**macOS / Linux**：

```bash
tar -xzf sanshi-ai-delivery.tar.gz
cd sanshi-ai-delivery
npm ci
cp .env.example .env
npm start
```

> 前端页面已预编译在包内（`web/dist/`），后端启动后直接托管，无需单独启动前端。

## 首次配置（3 步）

1. **创建管理员**：浏览器打开 `http://localhost:3000/setup`，设置管理员账号密码
2. **配置模型服务**：登录 → 系统设置 → 模型服务 → 填入 AI 服务商的 API 地址与密钥
3. **试一下**：回到首页，给 AI 发一条消息，确认能正常回复

## 常用命令

```bash
npm start         # 生产启动（使用已编译产物）
npm run dev       # 开发模式（源码热更新，二开人员用）
npm run build     # 重新编译后端（改了 src/ 源码后执行）
npm run build:web # 重新编译前端（改了 web/src/ 源码后执行）
npm test          # 运行测试
```

## 可选功能

### 演示数据（销售演示/培训用）

```bash
npx tsx scripts/seed-crm-demo.ts --write          # 播种（幂等可重复）
npx tsx scripts/seed-crm-demo.ts --clear --write  # 全部清理
```

### 数字员工容器执行

需要安装 Docker Desktop，然后：

```bash
docker pull riba2534/happyclaw-agent:latest
```

没有 Docker 时，网页对话功能不受影响，仅容器内执行不可用。

## 端口与访问

- 默认端口 `3000`，修改方式：`.env` 中设置 `WEB_PORT=其他端口`
- 局域网访问：用本机 IP 替换 localhost（注意防火墙放行端口）

## 下一步

- 生产环境部署 → [DEPLOYMENT.md](DEPLOYMENT.md)
- 备份/升级/故障处理 → [OPERATIONS.md](OPERATIONS.md)
