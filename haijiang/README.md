# 海江两应用后端（本地）

| 文件 | 端口 | 说明 |
|---|---|---|
| `bid-api.mjs` | 9207 | 招投标：采集、拆条款、**项目 CRUD**、标书登记、查重、docx |
| `mat-api.mjs` | 9208 | 物料估量：清单核算、**项目 CRUD**、**过磅回填**、历史校准 |
| `local-proxy.mjs` | 5199 | 本地联调代理：/hj-api→9207、/mat-api→9208、其余→8787 |
| `docx-builder.mjs` | — | docx 生成（bid-api 依赖） |

## 本地起法

```bash
# 1. 数据（首次）
node -e "..."   # 见会话记录：从 web/dist-root-local/leads-data.json 导入 leads
# 或直接用已有 haijiang/data/*.db

# 2. 两个 API
HJ_DB_FILE=<abs>/haijiang/data/leads.db HJ_API_PORT=9207 node bid-api.mjs
MAT_DB_FILE=<abs>/haijiang/data/materials.db MAT_API_PORT=9208 node mat-api.mjs

# 3. 代理（页面走 5199，API 自动转发）
node local-proxy.mjs
# 打开 http://127.0.0.1:5199/leads 与 /materials
```

线上由 nginx 反代 `/hj-api/`、`/mat-api/`，路径前缀在 nginx 侧剥离。

## P2 状态（2026-12-14）：跨应用联动 + 导航位置持久化

| 测试点 | 实现 | 接口 |
|---|---|---|
| INT-01 估量结果进投标 | 估量详情「同步至投标」→ 投标项目页显示「已挂估量 · X t · 成本 Y 万」 | `POST /projects/:id/sync-bid`（mat）→ `POST /hj-api/projects/:id/estimation`（bid） |
| INT-02 投标转估量 | 投标项目页「转估量」→ 建带 `bidProjectId` 的估量项目 | `POST /mat-api/projects` |
| SEC-03 操作留痕 | 按对象查动作历史 | `GET /hj-api/audit/:id` |
| NAV-03/06 | 二级/三级位置写 URL，刷新与回退都还原 | 前端 `useSearchParams` |

实测：估量 1,308,200 kg 同步到投标项目并读回一致；`?tab=project&project=bp_xxx&ptab=draft` 刷新后仍停在「标书生成」。

## P2 状态（2026-12-14）：跨应用联动 + 导航位置持久化

| 测试点 | 实现 | 接口 |
|---|---|---|
| INT-01 估量结果进投标 | 估量详情「同步至投标」→ 投标项目页显示「已挂估量 · X t · 成本 Y 万」 | `POST /projects/:id/sync-bid`（mat）→ `POST /hj-api/projects/:id/estimation`（bid） |
| INT-02 投标转估量 | 投标项目页「转估量」→ 建带 `bidProjectId` 的估量项目 | `POST /mat-api/projects` |
| SEC-03 操作留痕 | 按对象查动作历史 | `GET /hj-api/audit/:id` |
| NAV-03/06 | 二级/三级位置写 URL，刷新与回退都还原 | 前端 `useSearchParams` |

实测：估量 1,308,200 kg 同步到投标项目并读回一致；`?tab=project&project=bp_xxx&ptab=draft` 刷新后仍停在「标书生成」。

## P1 状态（2026-12-14）：采集锁修复

| 修复 | 做法 | 验证 |
|---|---|---|
| 僵尸锁永久卡死 | 重入保护加陈旧判定：`ended_at IS NULL` 且 `started_at` 超过 `CRAWL_STALE_MIN`（默认 30 分钟）视为僵尸，补 `ended_at` + `error='stale lock, auto-recovered'` 后放行 | 注入 45 分钟前的锁 → 自动回收并正常跑完 |
| 锁自我复制 | `main()` 全部收尾走 `finishRun()`：异常退出也补写 `ended_at`（此前只在成功/落库失败两处写） | 崩溃路径不再留 NULL |
| 前端假成功 | 脚本重入退出改 `exit(2)`；bid-api 据此返回 `skipped:true`；前端分四种结论（未执行 / 未完成 / 未产出 / 已结束但0条 / 完成） | 注入活跃锁 → 前端显示「本次未执行」而非「采集完成」 |

实测（2026-12-14 22:00）：点「立即采集」→ 状态条显示「正在采集 3s 配电箱: 42 条…」→ `fetched=160 updated=159` → 前端提示「采集完成 · 抓取 160 条」。

> 线上仍需执行一次：备份 `crawl_runs` 后跑上面的回收 SQL，或直接跑一次采集让它自愈（超 30 分钟的旧锁会被自动回收）。

## P0 状态（2026-12-14）

- ✅ `bid_projects` / `bid_parse_results` / `audit_log` + B4–B7
- ✅ `mat_projects` / `mat_measurements` / `audit_log` + M4–M7、M9
- ✅ 前端读写真实库：转项目、状态推进、目录/质检勾选、复核、过磅回填
- ⏳ 解析引擎（B8/B9）、文本查重（B14/B15）、采集僵尸锁（P1）
