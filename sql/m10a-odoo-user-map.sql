-- m10a · 底座用户 ↔ Odoo 用户映射（docs/weave/66 号 §五 / §13.4 · 69 号 W3 第 0 步 A1）
--
-- 为什么单独一份、且排在权限代码之前：
--   scope=self 要拼 [["user_id","=",<odoo_uid>]]，没有这个 odoo_uid 就拼不出条件，
--   权限只能停在"组织"一档 —— 那等于没做。所以这张表是权限的**前置数据**，
--   不是一个附属功能。同理不并进 m10 五表：迁移按文件记账，合在一起会让
--   "先有映射"被权限代码的进度拖住，也让只补映射的场景多跑四张无关的表。
--
-- 口径（§13.3 / §13.4）：
--   · 一个底座用户在**一个组织内**最多映射到一个 Odoo 用户；
--   · 同一组织内一个 Odoo 用户**只能被一个人占用** —— 否则 scope=self 会把两人的行
--     混成一批，且"谁看的是谁的"从此不可解释（这比绑错更糟：它不报错）；
--   · 匹配不到就不落行（不写"待定"行），接口原样返回 unmapped。
--
-- 只增不改：IF NOT EXISTS，可重复执行（执行器另有 checksum 保证不重跑）。
-- 注：accounts.email 不在这里加 —— 见 66 号 §13.2，走启动期 ensureColumn 自愈。

CREATE TABLE IF NOT EXISTS odoo_user_map (
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  odoo_uid    INTEGER NOT NULL,
  odoo_login  TEXT NOT NULL,
  -- 'email' | 'username' | 'manual'；manual 永不被自动匹配覆盖
  matched_by  TEXT NOT NULL CHECK (matched_by IN ('email', 'username', 'manual')),
  created_at  TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

-- 组织内 Odoo 用户唯一：两个人绑同一个 uid = self 档永远分不清是谁的行
CREATE UNIQUE INDEX IF NOT EXISTS idx_odoo_map_org_uid ON odoo_user_map(org_id, odoo_uid);
-- 反查「这个 Odoo 用户被谁占了」（候选列表要显示 bound_to）
CREATE INDEX IF NOT EXISTS idx_odoo_map_uid ON odoo_user_map(odoo_uid);
