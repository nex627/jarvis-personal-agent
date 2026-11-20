# 这台机器上有什么（101.43.152.61）

**唯一真相来源。** 接入一个应用就必须在这里加一行；不登记等于没接入 —— 半年后没人知道 `8903` 上跑的是什么。

## 已上线的应用

| slug | 端口 | 域名 / 入口 | 单元 | 名称 | 开启组织 | 上线日 | 备注 |
|---|---|---|---|---|---|---|---|
| `content-studio` | 8901 | `studio.sanshiai.com` | `content-studio-app` | 三施影创 | sszz | 2026-11-19 | 存量接管；代码仍在 `/opt/content-factory/backend`；`app_d36b785f`；老入口 `/video/` 已切到 8901，PM2 `cf-video-be` 已删除 |
| `smartphone` | 8902 | `smartphone.sanshiai.com` | `smartphone-app`（待建） | 智能手机 | sszz | 2026-11-20 | 仅完成平台注册（`app_66f2f67a`），代码尚未上传、服务未部署；`.env` 已生成于 `/opt/apps/smartphone`。代码到位后跑 `publish.sh`/`onboard.sh` 建 systemd + 证书 + 子域 |

## 底座与基础设施（别动）

| 东西 | 端口 | 说明 |
|---|---|---|
| 底座 `sanshi-base-test` | 8787 | `/base-test/`，对外 `erp.sanshiai.com/base-test/`；已开 `BASE_EXCHANGE_KEY` |
| 引擎 `sanshi-engine-test`（docker） | 3001（127.0.0.1） | 智能 ERP 后端 |
| 外贸工作台 `sanshi-waimao-test` | 3010 | `erp.sanshiai.com` |
| nginx `waimai-nginx`（docker） | 80 / 443 | 全站反代 + 证书 |
| `pm2-root` 管的旧服务 | 8001/8003/8790/8791/8796/8800-8803/8830 等 | 见 `pm2 list`，逐个迁到 systemd 后从表里划掉 |

## 端口分配规则

- **8900–8999：新应用专用区间**，按接单顺序分配，不回收（回收 = 老书签打到新应用）
- 分配前先 `ss -ltn | grep :89` 确认
- 底座/nginx/数据库这类基础设施**不在区间内**，也不许应用占用它们的端口
- 迁移完成后，老端口要确认释放（`ss -ltn | grep :<旧端口>` 无输出），并在下表标注「已释放」

## 分配记录

| 端口 | 给了谁 | 日期 | 状态 |
|---|---|---|---|
| 8901 | content-studio（三施影创） | 2026-11-19 | 使用中 |
| 8902 | smartphone（智能手机） | 2026-11-20 | 已分配（已注册未部署） |
| 8903 | — | — | 空闲 |
| 8904 | — | — | 空闲 |
| 8905 | — | — | 空闲 |
| 8820 | content-studio 旧端口 | — | 2026-11-19 已释放 |
