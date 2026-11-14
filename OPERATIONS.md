# 运维手册

面向负责本系统长期运行的运维人员。

---

## 1. 数据与备份

### 数据都在哪里

| 路径 | 内容 | 备份策略 |
|------|------|---------|
| `data/db/messages.db` | 主数据库（账号/会话/CRM/订单） | **每日** |
| `data/config/` | 模型密钥、会话密钥 | 变更时备份（含敏感信息，存放需加密） |
| `data/groups/` | 工作区文件 | 每日 |
| `data/imports/` | 导入的原始数据 | 变更时 |
| `data/plugins/` | 插件目录快照 | 可不备（可重建） |

### 正确的备份方式

**必须先做 WAL checkpoint 再拷贝**。SQLite 在 WAL 模式下运行，直接拷贝
`.db` 文件可能丢失未落盘数据，直接拷贝 `-wal`/`-shm` 更会导致损坏：

```bash
# 推荐脚本（内含 checkpoint + 一致性校验）
node scripts/backup-manifest.mjs

# 或最小化手动操作：
sqlite3 data/db/messages.db "PRAGMA wal_checkpoint(TRUNCATE);"
cp data/db/messages.db <备份目录>/
```

**恢复**：停止服务 → 覆盖 `data/` → 启动（首次启动自动做 schema 迁移）。

## 2. 升级

1. 备份 `data/`（按上节）
2. 停止服务
3. 用新版本程序目录覆盖代码（**不要覆盖 `data/`**）
4. `npm ci`（依赖有变更时）
5. 启动服务，观察日志确认迁移完成
6. `curl http://127.0.0.1:3000/api/health` 确认 healthy
7. 抽查核心功能（登录/对话/CRM 页面）

## 3. 进程守护

服务需在进程管理器下运行，**不要裸跑**：

| 平台 | 推荐方式 |
|------|---------|
| Linux | systemd（`Restart=always`，见 DEPLOYMENT.md 第 3 节） |
| Windows | nssm 注册 Windows 服务，或 pm2 |
| 通用 | pm2：`pm2 start dist/index.js --name sanshi-ai` |

> 注意：Web 管理界面的「重启」按钮是进程退出等守护方拉起。**裸跑模式下点击会导致停机**，必须由看门狗救回。

## 4. 日志

- 运行日志输出到 stdout（systemd 下 `journalctl -u sanshi-ai -f` 查看；pm2 下 `pm2 logs`）
- 日志级别调整：`.env` 中 `LOG_LEVEL=debug`（排查期临时用，平时 info）

## 5. 监控要点

| 指标 | 获取方式 | 告警建议 |
|------|---------|---------|
| 存活 | `GET /api/health` | 连续 3 次失败告警 |
| 磁盘 | 系统 monitoring | `data/` 所在分区 > 80% 告警 |
| 容器执行 | 日志关键字 `container` | 连续失败告警 |
| 模型服务 | 页面「模型服务」健康状态 | 连续 5xx 告警 |

## 6. 常见故障处理

| 现象 | 原因 | 处理 |
|------|------|------|
| 进程反复退出 | 端口占用/磁盘满/data 权限 | 查日志首条 error；`lsof -i:3000` |
| 数据库损坏（启动报 SQLite error） | 断电/直接拷贝了 wal 文件 | 用最近备份恢复；无备份时尝试 `sqlite3 ... ".recover"` |
| AI 不回复 | 模型密钥失效/额度耗尽/网络不通 | 系统设置→模型服务 测试连通性 |
| 容器任务全部失败 | Docker 未启动/镜像缺失 | `docker info`；`docker pull riba2534/happyclaw-agent:latest` |
| 登录锁死 | 多次失败触发锁定 | 等待锁定时间（默认 15 分钟）或管理员解锁 |
| 消息渠道断连 | 渠道凭据过期/网络策略变更 | 渠道页面重新授权 |

## 7. 安全巡检（建议每月）

- [ ] 管理员账号密码强度、无需用账号禁用
- [ ] `data/config/` 权限仅限运行用户
- [ ] 检查审计日志异常登录（页面「审计日志」）
- [ ] 确认备份可恢复（抽一次恢复演练）
- [ ] 依赖安全扫描：`npm audit --omit=dev`
