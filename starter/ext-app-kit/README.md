# 外部智能应用接入包

零依赖，Node ≥ 20。**三条命令完成接入，一条验证，容器可选。**

```bash
# 0. 同机部署（在服务器上跑）：systemd + 独立证书 + nginx server{}
bash deploy/publish.sh --slug video --dir /opt/video-app --port 8901 --domain video.sanshiai.com

# 1. 上架 + 配白名单 + 开启给组织 + 生成 .env
node connect.mjs \
  --platform https://erp.sanshiai.com/base-test \
  --org sszz --username admin \
  --slug reel --name 横竖屏视频工坊 \
  --origin https://video.example.com --entry https://video.example.com/

# 2. 全链路自检（不打浏览器）
node selfcheck.mjs --org sszz --username admin

# 3. 本地跑示例站
node server.mjs        # → http://127.0.0.1:8899

# 4. 或者容器跑（零依赖，构建几秒）
docker build -t video-app .
docker run -d --name video-app --env-file .env -p 8899:8899 video-app
```

> **「一键」到什么程度**：上架、配白名单、开启、写密钥、自检，全在这三条命令里。
> **你的业务服务本身还是要自己部署**（`Dockerfile` 只给了个能跑的壳）——平台不托管你的代码，
> 这是刻意的边界：你的存储/转码/带宽都归你，混在一起既没人能优化，出了事也分不清是谁的。

## 三个文件各管什么

| 文件 | 作用 | 你该改的地方 |
|---|---|---|
| `deploy/publish.sh` | **同机发布**：systemd + 独立证书 + nginx `server{}` + 健康检查。只追加、不改老配置，失败自动还原 | 参数在命令行，脚本本身一般不用改 |
| `connect.mjs` | **一键接入**：登平台 → 上架/更新 → 配白名单 → 开启给组织 → 写 `.env`。幂等，重复跑只更新不重建 | 一般不用改，参数都在命令行 |
| `selfcheck.mjs` | **一键自检**：签授权码 → 错密钥被拒 → 换票 → 读待办/概览/健康 → 跨域与越权反例 | 一般不用改 |
| `server.mjs` | **示例站**：完整的 authorize 换票 + 调 SDK，可当骨架抄 | 换成你自己的框架和页面 |
| `env.mjs` | 极简 `.env` 读写 | 不用动 |

`server.mjs` 是**教学用最小实现**：票据存内存、进程重启即掉线。生产该落库/Redis，
并把「票据 5 分钟过期」处理成静默重跳一次 authorize，而不是弹错误。

## 三个最容易踩的坑

1. **`--origin` 填成带路径的地址**：`https://video.com/app` 会被拒。白名单只收
   `协议+域名+端口`，路径不参与比对。
2. **`APP_ORIGIN` 与平台白名单不一致**：多了个结尾斜杠、少了端口、http 写成 https，
   都会表现为「页面能开但接口全 403」。`selfcheck` 的「白名单生效」一项专抓这个。
3. **忘了开启**：上架 ≠ 可用。authorize 拿到 `app_not_enabled` 是组织没开，
   不是密钥错。`connect.mjs` 已经帮你开了，换新组织时记得 `--enable-org`。

## 密钥

`APP_SECRET` 只在平台上架那一刻返回一次，之后库里只有哈希。

- 丢了 → `node connect.mjs ... --rotate`（**旧密钥立即失效**，线上会断，慎用）
- 它只该出现在两个地方：你的服务端环境变量、换票那一次请求体。
  浏览器侧永远拿不到——示例站的 `/api/*` 没有一个接口会把它吐回去。
