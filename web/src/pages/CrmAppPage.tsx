/**
 * CRM 客户管理 · 智能应用（docs/weave/63/64 号）。
 *
 * 自 2026-11-18 起改为「智能应用工厂」的产物：
 *   本页只是 appKey=crm 的入口壳，真正的界面由通用工厂页按配方渲染。
 *   数据业务真源 = Odoo（crm.lead），Connector 走 JSON-RPC 直连，首版只读。
 *   旧的手写独立表页面已废弃（61 号 D0），代码见 git 历史。
 *
 * 新增其他 Odoo 模块（ERP/订单/库存…）= 加配方 + Connector，前端零改动。
 */
import GenericAppPage from '../factory/GenericAppPage';

export default function CrmAppPage() {
  return <GenericAppPage appKey="crm" />;
}
