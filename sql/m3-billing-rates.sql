-- ============================================================
-- M3 计费费率表（适配层用）
-- 从旧引擎 src/credits/credit-config.ts 移植口径：峰/谷每百万 tokens 定价。
-- 设计边界：底座只认 ledger 固定单价（agent.price）作为已扣积分事实源；
-- 本表只提供「token 计价」的费率参数，供读时派生成本使用，不写第二套账本。
-- 当前 DEV 只留一行当前生效费率；版本化（最大 version 生效）可后续加。
-- ============================================================

CREATE TABLE IF NOT EXISTS billing_rates (
  id                        TEXT PRIMARY KEY,
  version                   INTEGER NOT NULL,
  peak_input_per_m          REAL NOT NULL DEFAULT 20,   -- 峰 未命中缓存输入
  peak_input_cached_per_m   REAL NOT NULL DEFAULT 4,    -- 峰 命中缓存输入
  peak_output_per_m         REAL NOT NULL DEFAULT 60,   -- 峰 输出
  valley_input_per_m        REAL NOT NULL DEFAULT 10,   -- 谷 未命中缓存输入
  valley_input_cached_per_m REAL NOT NULL DEFAULT 2,    -- 谷 命中缓存输入
  valley_output_per_m       REAL NOT NULL DEFAULT 30,   -- 谷 输出
  peak_start_hour           INTEGER NOT NULL DEFAULT 9, -- 上海时区高峰起点（含）
  peak_end_hour             INTEGER NOT NULL DEFAULT 21,-- 上海时区高峰终点（不含）
  created_at                TEXT NOT NULL
);
