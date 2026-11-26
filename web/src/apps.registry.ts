// 智能应用清单（本机自带那部分）
//
// 口径（docs/193 / docs/194）：智能应用 = **不写 Odoo 的业务应用**，一个公司台里多个应用。
// 两类接入方式，页面上分两组：
//   · 本机自带（本文件）：随版本上线，数据在自己库里（mail_* / social_* / site_*），不能按组织单独关；
//   · 平台接入（apps 表）：平台上登记、按文档对接、按组织启用，如三施影创。
//
// 这里只声明「有哪些应用、叫什么、点去哪」，不复制各模块的业务逻辑——
// 三个模块有自己的 page / route / API / 表，改动互不影响，这就是"独立代码模块"的落点。
//
// 2026-11-26 新增（docs/194 §2）：此前这三个只在侧栏有入口，/apps 页看不到，
// 用户点「智能应用」发现少东西。现在 /apps 与侧栏都从这份声明渲染，不再各写一遍。
import { Globe, Mail, Share2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface BuiltinApp {
  /** 稳定标识（报表 / 埋点用，不随文案变） */
  key: string;
  name: string;
  /** 一句话职责：取自各页 PageShell 的真实 subtitle，不另写卖点 */
  summary: string;
  /** 应用首页路由 */
  path: string;
  icon: LucideIcon;
}

export const BUILTIN_APPS: BuiltinApp[] = [
  {
    key: 'mail',
    name: '邮件营销',
    summary: '自动邮件业务、发送结果、客户回复与异常',
    path: '/email-business',
    icon: Mail,
  },
  {
    key: 'social',
    name: '社媒运营',
    summary: 'LinkedIn 内容日历与发布管理，与买家信号联动',
    path: '/social',
    icon: Share2,
  },
  {
    key: 'website',
    name: '独立站增长',
    summary: 'SEO 搜索 + GEO AI 引用，建站专家执行、看板管验收',
    path: '/website',
    icon: Globe,
  },
];
