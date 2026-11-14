-- ============================================================
-- M6：组织 = 群组
--
-- 背景（2026-11-14 第三轮修正）：
--   前两轮把「普通成员 / 组织管理员 / 平台运营」当成三个身份层级，
--   这是错的。真实情况是：
--     · 人只有一个身份（前台登录一次）；
--     · 组织是群组，人可以自由创建、加入多个；
--     · 「组织管理员」是**某个组织里的角色**，不是一种人；
--     · 平台只在治理面出现：审核组织、解散组织。
--
-- 因此本迁移不改任何业务表的隔离口径（org_id 仍是硬边界），只把
-- 「人与组织的关系」补齐成一等多对多：
--   · tenants  增加 加入方式 / 审核状态 / 创建者 / 解散留痕
--   · accounts 从「租户内账号」升级为「成员关系」（一个 user_id 可有多行）
--   · 新增 org_invites（邀请码）、org_join_requests（申请加入）
--
-- ★ 只增不改：所有列都可空、带默认值，老数据语义不变。
-- ============================================================

-- ---------- 1. 组织（群组）自身 ----------
ALTER TABLE tenants ADD COLUMN description    TEXT;
ALTER TABLE tenants ADD COLUMN join_policy    TEXT DEFAULT 'invite';    -- open | apply | invite
ALTER TABLE tenants ADD COLUMN review_status  TEXT DEFAULT 'approved';  -- pending | approved | rejected
ALTER TABLE tenants ADD COLUMN created_by     TEXT;                     -- username
ALTER TABLE tenants ADD COLUMN reviewed_by    TEXT;
ALTER TABLE tenants ADD COLUMN reviewed_at    TEXT;
ALTER TABLE tenants ADD COLUMN review_note    TEXT;
ALTER TABLE tenants ADD COLUMN dissolved_at   TEXT;
ALTER TABLE tenants ADD COLUMN dissolved_by   TEXT;
ALTER TABLE tenants ADD COLUMN dissolve_reason TEXT;

-- ---------- 2. 成员关系 ----------
-- status：active 在组内 / pending 待组织管理员批 / suspended 停用 / left 已退出
ALTER TABLE accounts ADD COLUMN status     TEXT DEFAULT 'active';
ALTER TABLE accounts ADD COLUMN invited_by TEXT;
ALTER TABLE accounts ADD COLUMN apply_note TEXT;

-- 原先 user_id 全局唯一 —— 它把「一个人只能属于一个组织」写死进了索引，
-- 是这一轮最硬的一堵墙。改成「同一组织内唯一」：人在组内一份身份，
-- 跨组可以有多份，但 user_id 保持不变（积分账本 / 任务归属靠它串起来）。
DROP INDEX IF EXISTS idx_accounts_uid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_org_uid
  ON accounts(tenant, user_id);
CREATE INDEX IF NOT EXISTS idx_accounts_uid ON accounts(user_id);

-- ---------- 3. 邀请码 ----------
CREATE TABLE IF NOT EXISTS org_invites (
  code       TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'member',
  max_uses   INTEGER NOT NULL DEFAULT 1,
  used       INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  revoked    INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invite_org ON org_invites(org_id);

-- ---------- 4. 申请加入 ----------
CREATE TABLE IF NOT EXISTS org_join_requests (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  username   TEXT NOT NULL,
  note       TEXT,
  status     TEXT NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending','approved','rejected','cancelled')),
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_join_pending
  ON org_join_requests(org_id, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_join_org ON org_join_requests(org_id, status);
