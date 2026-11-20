# 部署脚本（101.43.152.61）

应用代码和底座在**同一台服务器**上，但不是一个进程：各自 `systemd` 单元、各自端口、各自数据目录。
完整规范见 [`docs/97`](../../../docs/97-新应用接入标准流程-20261119.md)（机器执行版：[`docs/98`](../../../docs/98-AI接入指令-20261119.md)）。

```
┌─ 101.43.152.61 ────────────────────────────────────────────┐
│  systemd: sanshi-base-test      :8787  ← 底座（/base-test/）│
│  systemd: content-studio-app    :8901  ← 三施影创           │
│  systemd: <slug>-app            :890x  ← 后续应用           │
│  docker : waimai-nginx          :443   ← 反代 + 证书        │
└────────────────────────────────────────────────────────────┘
```

## 四个脚本

| 脚本 | 在哪跑 | 干什么 |
|---|---|---|
| `ship.sh` | **本地** | 打包上传到 `/opt/apps/<slug>`（tar 管道，排除 `node_modules/.env/.git`） |
| `onboard.sh` | 服务器 | **新应用**一条命令：预检 → 接入 → 部署 → 自检 |
| `adopt.sh` | 服务器 | **存量应用**一条命令：探测 → 接入 → 换托管 → 可选切入口 |
| `publish.sh` | 服务器 | 只做部署：systemd + 独立证书 + nginx 子域 |

## 新应用

```bash
# 本地
bash deploy/ship.sh --dir ./my-app --slug myapp

# 服务器
bash /opt/ext-app-kit/deploy/onboard.sh \
  --slug myapp --dir /opt/apps/myapp --port 8902 \
  --domain myapp.sanshiai.com --name "我的应用"
```

## 存量应用（已经在跑，要规范）

```bash
bash /opt/ext-app-kit/deploy/adopt.sh \
  --slug content-studio --dir /opt/content-factory/backend \
  --port 8901 --domain studio.sanshiai.com --name 三施影创 \
  --pm2 cf-video-be --old-port 8820 --cutover
```

| 参数 | 作用 |
|---|---|
| `--pm2 <name>` | 接管完成后停掉这个 PM2 进程（避免两份抢 sqlite） |
| `--old-port <n>` | 现在的端口，`--cutover` 时用它精确替换 nginx 的 `proxy_pass` |
| `--cutover` | 把老入口切到新端口（不加则老入口完全不动，新子域独立可用） |
| `--patch-port` | 代码里 `PORT = 8820` 写死时，允许改一行成读环境变量（先备份） |
| `--dry-run` | 只打印将要做什么 |

**顺序保证**：先起新端口 → 健康检查通过 → 才动 PM2 和 nginx。任何一步失败，老站都不受影响。

## 密钥

底座开了 `BASE_EXCHANGE_KEY`，`connect.mjs` / `selfcheck.mjs` 需要它：

```bash
export BASE_EXCHANGE_KEY=$(awk -F= '/^BASE_EXCHANGE_KEY=/{print $2}' /opt/sanshi-base-test/config/secrets.local.env)
```

`APP_SECRET` 只在平台上架那一刻返回一次，之后库里只有哈希。`.env` 权限 600，不进 git、不进镜像、不进前端。
丢了 → `connect.mjs --rotate`（**旧密钥立即失效**，线上会断）。

## 为什么不改老 nginx 配置

`/opt/waimai-ai/deploy/nginx.conf` 一个文件罩着外贸版、saas 租户、手表语音、底座 `/base-test/` 好几套东西，
其中一条写错的代价是**全站 502**。所以脚本只做两件低风险的事：

- **追加**新 `server{}` 到文件末尾（不进任何既有块）
- 改之前 `cp` 备份成 `.bak-ext-<时间戳>`，`nginx -t` 不通过就自动还原

`--cutover` 会改已有块里的 `proxy_pass`，但只替换 `172.17.0.1:<--old-port>` 这一个精确字符串，同样先备份、失败还原。

## 为什么默认给子域

`--domain` 模式 = 独立 origin。白名单、票据、CORS 才有意义。
同域子路径（`erp.sanshiai.com/xxx/`）复用证书看似省事，但同源下 `base_sid` cookie 直接可见，
应用可以绕过票据读底座全量接口 —— 边界形同虚设。**同机不代表同域。**

## 已知限制

- `publish.sh` 默认只认 `server.mjs`；其它运行时用 `--start "<命令>"`
- 证书只在首次签发，90 天续期要手工跑一次
- 应用若绑 `172.17.0.1`（为给 nginx 容器访问），健康检查会同时探 `127.0.0.1` 和 `172.17.0.1`
