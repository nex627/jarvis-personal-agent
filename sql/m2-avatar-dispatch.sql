-- ============================================================
-- M2 迁移：分身调度链（append-only 日志）
--
-- 规范：DDL 只增不删；M0 / M1 一行不动（总纲 D6 / 研发流程规范 DV5）。
-- 定位：不是账本（余额仍只由 SUM(ledger.amount) 得出），也不是 token 遥测（M1）。
--   它是「调用链每一跳」的凭据：谁的分身、把哪个任务、转给哪个产品的哪个智能体、
--   耗时多少、成功还是降级。出问题时一眼判断是产品侧还是底座侧（硬约束一 §3）。
--
-- ref_id 与 ledger / model_calls 对齐，一次可查全链路。
-- status: ok / duplicate / forbidden / insufficient_credits / model_error / waiting_human
-- ★ 模型失败不写 ledger，但必须写一条 model_error / waiting_human 留痕。
-- ============================================================

CREATE TABLE IF NOT EXISTS dispatch_runs (
  id            TEXT PRIMARY KEY,
  ref_id        TEXT NOT NULL UNIQUE,        -- 幂等键，与 ledger.ref_id 对齐
  org_id        TEXT NOT NULL,               -- 硬隔离边界，所有查询第一条 WHERE
  task_id       TEXT,                        -- 关联任务；直接派活时为空
  avatar_id     TEXT NOT NULL,               -- 调度者（分身），默认取当前账号
  charged_to    TEXT NOT NULL,               -- 由底座从会话解出，记在发起人身上
  agent_id      TEXT NOT NULL,               -- 真正执行的智能体
  product_id    TEXT,                        -- 责任边界：一眼看出是哪个产品
  status        TEXT NOT NULL
                CHECK (status IN ('ok','duplicate','forbidden','insufficient_credits','model_error','waiting_human')),
  error_code    TEXT,
  latency_ms    INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL                -- 统一 UTC
);
CREATE INDEX IF NOT EXISTS idx_dr_org   ON dispatch_runs(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dr_task  ON dispatch_runs(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dr_ref   ON dispatch_runs(ref_id);
