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
import { Calculator, FileSearch, Globe, GraduationCap, Handshake, Mail, Share2 } from 'lucide-react';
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
  // docs/227 D3：伙伴管理在 Odoo 没有对应模块，按「不写 Odoo 的进智能应用」判据（docs/193）归入本表，
  // 与邮件 / 社媒 / 独立站同源渲染：/apps 卡片与侧栏入口都由这份声明提供，不再在 nav-items 里另写一遍。
  {
    key: 'partners',
    name: '伙伴管理',
    summary: '联营伙伴档案、能力覆盖与协议到期',
    path: '/partners',
    icon: Handshake,
  },
  // docs/227 11-29：学院为平台自研（Odoo 无培训模块），按「不写 Odoo 的进智能应用」
  // 判据（docs/193）归入本表。页面与 /api/academy 接口均已存在，这里只补声明，
  // /apps 卡片与侧栏入口由同一份声明渲染，不另写导航项。
  {
    key: 'academy',
    name: '学院',
    summary: '课程中心、AI 教练、实战任务与成长档案',
    path: '/academy',
    icon: GraduationCap,
  },
  // 2026-12-10：标书线索（海江演示）。与伙伴管理同级的平台内页面（modules/LeadsPage.tsx），
  // 左侧主导航照常在，不做整页跳转。数据来自每天 08:30 的采集脚本
  // （/opt/haijiang/crawl-daily.mjs → web/dist/leads-data.json），页面只负责渲染。
  {
    key: 'leads',
    name: '标书线索',
    summary: '河北公共资源交易平台的招标线索台账，重招项目按轮次串联',
    path: '/leads',
    icon: FileSearch,
  },
  // 2026-12-10：核算项目（海江演示）。与标书线索同壳（modules/MaterialsPage.tsx）。
  // 一行一个待核算项目，版本挂在行下；置信度四档，低档行带灰底不能拿去报价。
  // 场景两类：卖设备算成本 / 收购估含量（客户原话"收购业务就是 2"，同一套含量模型）。
  {
    key: 'materials',
    name: '核算项目',
    summary: '铜钢铝含量预估与成本估算，图纸版本对比，AI 出数人复核',
    path: '/materials',
    icon: Calculator,
  },
];
