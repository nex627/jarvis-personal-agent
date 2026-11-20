/**
 * Connector 厂商注册表（docs/weave/71 号 §三）
 *
 * 工厂只通过这里拿厂商实现。新增厂商（MES / 金蝶 / 用友）= 新建一个目录实现六动词 + 在这张表登记，
 * factory.mjs 一行都不用改。这是「统一开发」能不能成立的分界线。
 */
import * as odoo from './odoo/index.mjs';

const PROVIDERS = { odoo };

/** 取厂商实现；未知厂商返回 null（调用方给 NO_CONNECTOR/MANIFEST_MISMATCH） */
export function getProvider(vendor = 'odoo') {
  return PROVIDERS[vendor] || null;
}

/** 已登记厂商清单（健康检查 / 管理页展示用） */
export function listVendors() {
  return Object.entries(PROVIDERS).map(([name, p]) => ({ name, capabilities: p.capabilities || {} }));
}

export const DEFAULT_VENDOR = 'odoo';
