-- ============================================================
-- M1 迁移：真实模型调用计量明细（append-only 遥测，不是账本）
--
-- 规范：DDL 只增不删；已执行的 M0 一行不动（总纲 D6 / 研发流程 DV5）。
-- 为什么单独一张表：ledger.amount 是「余额影响值」、按注册单价扣；
--   token 用量是遥测，语义不同。塞进 ledger.note 会让对账永远查不清。
--   balance = SUM(ledger.amount) 这个口径不因本表而改变。
--
-- status: ok = 真实模型成功 / mock = 本地模拟 / error = 调用失败（不记账）
-- ★ 模型调用失败不写 ledger，但写一条 error 明细，用于排障与成本归因。
-- ============================================================

CREATE TABLE IF NOT EXISTS model_calls (
  id                TEXT PRIMARY KEY,
  ref_id            TEXT NOT NULL,          -- 与 ledger.ref_id 对齐，可一次查出「这次调用花了多少」
  org_id            TEXT NOT NULL,          -- 硬隔离边界，所有查询第一条 WHERE
  charged_to        TEXT NOT NULL,          -- 由底座从会话解出
  agent_id          TEXT NOT NULL,
  model             TEXT NOT NULL,
  provider          TEXT NOT NULL,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens      INTEGER NOT NULL DEFAULT 0,
  latency_ms        INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL CHECK (status IN ('ok','mock','error')),
  error_code        TEXT,
  created_at        TEXT NOT NULL           -- 统一 UTC
);
CREATE INDEX IF NOT EXISTS idx_mc_org    ON model_calls(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mc_agent  ON model_calls(agent_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mc_ref    ON model_calls(ref_id);
