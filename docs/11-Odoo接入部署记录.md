# 外贸版 Odoo 接入部署记录（2026-11-04）

> 🗄 **上一代历史材料（docs/00–86）**：仅作历史留档，不是本平台的现行依据。现行口径见 [`docs/README.md`](README.md)。


> 目标：把 `D:\dev\odoo-port-20261102-release` 那套 Odoo 能力落到外贸版（`waimao.sanshiai.com`）。
> 本文只记**实际做了什么、怎么验、怎么回滚**；方案背景见交付包 `README.md`。

---

## 一、最终形态

```
62.234.28.244（外贸版服务器，8C/30G）
├── Docker: waimao-odoo      Odoo 19.0-20260528  127.0.0.1:8069
├── Docker: waimao-odoo-db   PostgreSQL 16       内网 5432
├── systemd: waimao-ai-mrp-tools     :8800  93 个工具（制造/库存/销售/采购/质量）
├── systemd: waimao-ai-crm-tools     :8801   3 个工具（客户/商机/互动）
├── systemd: waimao-ai-odoo-tools    :8802   5 个工具（经营看板聚合）
└── systemd: sanshi-waimao           :3010  外贸版引擎（已接 Odoo）
```

浏览器访问路径：`https://waimao.sanshiai.com/erp/` → nginx → `127.0.0.1:8069`
（nginx 把 **Host 改写成库名 `erp_waimao`**，Odoo 靠 Host 选库）

---

## 二、Odoo 实例

| 项 | 值 |
|---|---|
| 部署目录 | `/opt/waimao-odoo/` |
| 数据库 | `erp_waimao`（**未装 demo 数据**） |
| 已装模块 | base, mail, sale_management, purchase, stock, account, mrp, hr, crm + 自研 4 个 |
| 自研模块 | `hc_biz`（售后/报销）、`hc_quality`（IQC/FAI/FQC）、`workhub_sso`（免密）、`workhub_brand`（白标） |
| API 账号 | `waimao_api`（uid=5），已授 7 个业务组：销售/采购/库存/制造/财务/产品经理 |
| 口令存放 | `/opt/waimao-odoo/.env`（600）、`config/odoo.conf`（640，属主 100:101） |
| 安全 | `list_db=False`、`dbfilter=^(odoo\|erp_.*)$`、8069 **仅绑 127.0.0.1** |

> **2026-11-08 线上只读核验勘误**（`docs/66 §六`）：`config/odoo.conf` 实际为
> `dbfilter=^erp_waimao$`、`list_db=False`、`workers=4`、`proxy_mode=True`，**无 `db_name`**；
> `pg_database` 只有 `erp_waimao` + `postgres`。本文 §四 描述的 `/erp/` 反代 location 与
> `proxy_set_header Host erp_waimao`，在当前 nginx conf 中已不存在（现为
> `location ~ ^/(web\|odoo\|...)` + `Host $host`）。以上属文档过时，**本次未改线上任何配置**。

> 🔴 容器内 odoo 用户是 `uid=100 gid=101`，配置类文件必须 `chown 100:101` 且至少组可读，
> 否则 entrypoint 的 `wait-for-psql.py` 读不到 `[options]` 段，容器无限重启。

---

## 三、账号互通（单向免密）

链路：前端按钮 → `GET /api/erp/odoo-sso/ticket` → 引擎用 `WORKHUB_SSO_SECRET` 签
`HMAC-SHA256("<login>|<ts>")`（TTL 60s）→ 浏览器开
`/erp/auth/workhub-ticket?...&sig=...` → Odoo 插件验签 → `session.finalize()` 建会话 → 303 到 `/erp/web`。

| 环节 | 文件 |
|---|---|
| 引擎签发 | `src/routes/odoo-sso.ts`（挂 `/api/erp/odoo-sso`，**必须在 `/api/erp` 之前注册**） |
| Odoo 验签 | `/opt/waimao-odoo/addons/workhub_sso/controllers.py` |
| 共享密钥 | `/opt/waimao-odoo/config/sso.secret` = 引擎 `.env` 的 `WORKHUB_SSO_SECRET` |
| 前端入口 | `web/src/components/layout/OdooBackendButton.tsx`（侧栏工厂图标） |

**账号映射**：用户名小写直传；Odoo 侧找不到该 login 时回落 `admin`
（外贸版现有账号 `waimaoadmin/chief01/doc01/pur01/salesa…` 在 Odoo 里都还不存在）。
实测：`waimaoadmin` → Odoo `admin`（uid=2），`waimao_api` → uid=5，均拿到 `session_id`。

> 若要按岗位分权，在 Odoo 建同名账号即可，代码不用改。

---

## 四、nginx 反代（关键，容易踩）

`/etc/nginx/conf.d/waimao.sanshiai.com.conf` 新增 `location ^~ /erp/`：

```nginx
proxy_pass http://127.0.0.1:8069/;
proxy_set_header Host erp_waimao;              # ★ Odoo 靠 Host 选库
proxy_set_header Accept-Encoding "";           # ★ 不关压缩，sub_filter 不生效
proxy_redirect ~^/(.*)$ /erp/$1;               # ★ Location 补前缀
sub_filter '"/web/' '"/erp/web/';              # 双引号形式的绝对路径
sub_filter "'/web/" "'/erp/web/";              # 单引号形式
sub_filter '"/longpolling/' '"/erp/longpolling/';
sub_filter '"/mail/' '"/erp/mail/';
sub_filter '"/odoo' '"/erp/odoo';
sub_filter_types application/javascript text/javascript;
```

四条缺一不可：**Host 不改则 404（库选不中）；Accept-Encoding 不关则 sub_filter 静默不生效；
proxy_redirect 不加则 303 跳到站点根被引擎 404；sub_filter 只写双引号则 JS 里的单引号路径仍漏改。**

---

## 五、智能体工具箱（101 个工具）

| 服务 | 端口 | 工具数 | 用途 |
|---|---:|---:|---|
| ai-mrp-tools | 8800 | 93 | 销售订单进度/库存可用量/生产工单/BOM/齐套/缺料扫描/质量 |
| ai-crm-tools | 8801 | 3 | 客户查询/商机状态/互动历史 |
| ai-odoo-tools | 8802 | 5 | 经营看板聚合（销售/采购/库存/制造/CRM） |

MCP 条目写在 `/opt/sanshi-waimao/data/mcp-servers/system/servers.json`（`system` = 全租户共享）：

```
http://127.0.0.1:8800/mcp?db=erp_waimao&write=1
http://127.0.0.1:8801/mcp?db=erp_waimao
http://127.0.0.1:8802/mcp?db=erp_waimao
```

> 引擎是宿主进程，用 `127.0.0.1` 即可；**不要照抄 101 的 `172.17.0.1`**（那是容器视角）。

实测：`crm_customer_lookup` 返回 3 条往来单位、`mrp_stock_availability` 正常返回空集（尚无产品）。

---

## 六、引擎环境变量（`/opt/sanshi-waimao/.env`）

```bash
ODOO_BASE_URL=http://127.0.0.1:8069
ODOO_PUBLIC_BASE_URL=https://waimao.sanshiai.com/erp   # 浏览器视角，≠ BASE_URL
ODOO_DB=erp_waimao
ODOO_USER=waimao_api
ODOO_PASSWORD=<同 /opt/waimao-odoo/.env 的 ODOO_MASTER_PASSWORD>
WORKHUB_SSO_SECRET=<同 config/sso.secret>
```

---

## 七、构建 релиз 的重要变化

新增 `scripts/postbuild-restore-orphans.mjs`，**每次 tsc 之后必须跑**：

```bash
sh build-in-docker.sh backend && node scripts/postbuild-restore-orphans.mjs
```

它把三块「线上有、源码无」的产物补回去（详见 `docs/09` 附录 A 的 W-1/W-2/W-3）：
`routes/trade.js`（392 行跨职能协作）、`crm-dedup.js` + `erp-import.js`、
`index.js` 里三个 IPC case（`crm_dedup_check` / `erp_import_partners` / `erp_confirm_partners`）。

**验证手段**：修好之后重新全量编译，`index.js` 与线上 md5 完全一致（`e5be4e2e…`）⇒ 构建可复现。

---

## 八、回滚

| 范围 | 操作 |
|---|---|
| 引擎产物 | `cp -a /opt/backup_dist_<ts>/dist/. /opt/sanshi-waimao/dist/ && systemctl restart sanshi-waimao` |
| 前端 | `cp -a /opt/sanshi-waimao/web/dist.bak-<ts>/. /opt/sanshi-waimao/web/dist/` |
| nginx | `cp /etc/nginx/conf.d/waimao.sanshiai.com.conf.bak.<ts> <原路径> && nginx -t && nginx -s reload` |
| Odoo | `cd /opt/waimao-odoo && docker compose down`（数据在 `data/db`，不删） |
| 工具服务 | `systemctl disable --now waimao-ai-mrp-tools waimao-ai-crm-tools waimao-ai-odoo-tools` |

---

## 九、尚未完成（下一步）

| 项 | 状态 | 说明 |
|---|---|---|
| **富卡片全覆盖** | 未做 | 需搬 `card-merge.ts` + 补 `web.ts` 回执四件 + `BizCard.tsx` / `BizDetailPanel.tsx` / 待办页 / 侧栏详情面板 |
| **CRM/ERP 数据源切到 Odoo** | 未做 | 用户决定「不迁旧数据，全部对接」⇒ CRM 37 客户、ERP 10 订单等页面需改读写 Odoo 模型 |
| Odoo 侧账号矩阵 | 未做 | 现在全员回落 admin；要分权需在 Odoo 建 `waimao*` 角色账号 |
| 备份策略 | 未做 | 建议给 `erp_waimao` 加每日 `pg_dump` |
| 磁盘 | 已缓解 | 清理前 90%（8.3G）→ 清理后 79%（17G）；Odoo 数据增长需持续观察 |
