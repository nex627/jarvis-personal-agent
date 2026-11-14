/**
 * CRM 演示数据播种（管件外贸风格）—— 幂等脚本，可重复执行。
 *
 * 背景：seed-demo 只播种了 ERP/成交层的客户，`crm_customers` /
 * `crm_contacts` / `crm_follow_ups` 仍是空表，导致 CRM 页 8 个 KPI 全 0、
 * 分布图空白。本脚本补齐这三张表的演示数据，只写 `is_demo = 1` 的行。
 *
 * 用法（必须在工程根目录执行，PROJECT_ROOT 取 process.cwd()）：
 *   npx tsx scripts/seed-crm-demo.ts                 # 默认 dry-run：只统计，不写库
 *   npx tsx scripts/seed-crm-demo.ts --write         # 真正写库（--apply 同义）
 *   npx tsx scripts/seed-crm-demo.ts --clear --write # 清理演示客户及其联系人/跟进/时间线
 *   npx tsx scripts/seed-crm-demo.ts --user admin    # 指定归属用户（默认 admin）
 *   npx tsx scripts/seed-crm-demo.ts --help
 *
 * 安全约定：
 *   - 默认 dry-run，必须显式 --write 才落库；被 import 时不会执行任何写库动作；
 *   - 只插入 is_demo = 1 的行，绝不修改真实客户数据；
 *   - 客户按 (owner_user_id, name, is_demo) 判重，重复执行不会产生脏数据；
 *   - --clear 只删除 is_demo = 1 的客户，以及挂在这些客户下的联系人与跟进。
 */
import { pathToFileURL } from 'node:url';

import { getDb, initDatabase } from '../src/db.js';

/** 演示客户定义（孟村 / 沧州管件产业带 + 海外买家市场） */
interface DemoCustomer {
  key: string;
  name: string;
  company_type: string;
  industry: string;
  region: string;
  contact_name: string;
  contact_title: string;
  contact_phone: string;
  source: string;
  stage: string;
  lifecycle_stage: string;
  intent_level: string;
  deal_probability: number;
  intent_product: string;
  budget_estimate: string;
  key_requirements: string;
  follow_up_records: string;
  /** 距今天数（负数=未来） */
  next_follow_up_days: number | null;
  created_days_ago: number;
  tags: string[];
  business_profile: string;
  risk_notes_360: string;
  competitor_info: string;
  contacts: Array<{
    name: string;
    title: string;
    email: string;
    phone: string;
    language: string;
    is_primary: boolean;
    notes: string;
  }>;
  follow_ups: Array<{
    title: string;
    due_days: number;
    status: string;
    remark: string;
  }>;
  timeline: Array<{ kind: string; summary: string; days_ago: number }>;
}

const DEMO_CUSTOMERS: DemoCustomer[] = [
  {
    key: 'ht',
    name: '孟村回族自治县宏泰管件制造有限公司',
    company_type: '规上制造',
    industry: '管件制造',
    region: '阿联酋 · 迪拜',
    contact_name: '张宏泰',
    contact_title: '总经理',
    contact_phone: '+971-4-8871-2201',
    source: '迪拜五金展 Big 5 名片',
    stage: '商务谈判',
    lifecycle_stage: '洽谈',
    intent_level: '高',
    deal_probability: 65,
    intent_product: '不锈钢对焊管件出口',
    budget_estimate: '120万',
    key_requirements:
      'ASTM A403 WP316L 弯头/三通，DN50-DN200，需 EN 10204 3.1 证书；首批 2 个 40HQ，要求 30 天交货。',
    follow_up_records:
      '9/18 迪拜展会现场报价 FOB 天津；9/26 客户要求按 DN 分项核价并补材质单；10/08 已寄样 6 件。',
    next_follow_up_days: -3,
    created_days_ago: 26,
    tags: ['展会线索', '不锈钢316L', 'FOB天津'],
    business_profile: '阿联酋本地管件分销商，年采购额约 600 万美元，主供油气与海水淡化工程。',
    risk_notes_360: '价格敏感，要求账期 60 天；需确认中信保额度。',
    competitor_info: '印度 Rajendra 报价低 4%，但交期 45 天且无 3.1 证书。',
    contacts: [
      {
        name: '张宏泰',
        title: '总经理',
        email: 'hongtai.zhang@ht-fittings.ae',
        phone: '+971-4-8871-2201',
        language: '英语',
        is_primary: true,
        notes: '决策人，习惯 WhatsApp 沟通，回复快。',
      },
      {
        name: 'Aisha Rahman',
        title: '采购主管',
        email: 'aisha.r@ht-fittings.ae',
        phone: '+971-4-8871-2233',
        language: '英语',
        is_primary: false,
        notes: '负责比价与订单执行，需要每单提供 COO。',
      },
    ],
    follow_ups: [
      { title: '确认 DN 分项核价表', due_days: -3, status: '待跟进', remark: '连同 3.1 证书样本一起发' },
      { title: '寄样 6 件后回访', due_days: 2, status: '待跟进', remark: '问清打压测试结果' },
      { title: '展会名片录入 CRM', due_days: -20, status: '已完成', remark: '' },
    ],
    timeline: [
      { kind: 'stage', summary: '生命周期推进至「洽谈」', days_ago: 4 },
      { kind: 'follow', summary: '已完成跟进：寄样 6 件（DN50/DN100）', days_ago: 8 },
      { kind: 'quote', summary: '生成报价单 QT-2026-318（FOB 天津 / USD）', days_ago: 12 },
    ],
  },
  {
    key: 'xd',
    name: '沧州鑫达不锈钢管件有限公司',
    company_type: '规上制造',
    industry: '管件制造',
    region: '意大利 · 米兰',
    contact_name: '李鑫',
    contact_title: '外贸经理',
    contact_phone: '+39-02-5501-8820',
    source: '官网询盘（英文站）',
    stage: '方案报价',
    lifecycle_stage: '方案',
    intent_level: '高',
    deal_probability: 55,
    intent_product: 'EN 10253 弯头出口',
    budget_estimate: '86万',
    key_requirements:
      'EN 10253-4 1.4404 长半径弯头，需 PED 2014/68/EU 合规文件与意大利语铭牌。',
    follow_up_records:
      '9/22 收到官网询盘，已回技术澄清；10/06 提交首版报价与 PED 证书扫描件。',
    next_follow_up_days: -1,
    created_days_ago: 18,
    tags: ['官网询盘', 'PED认证', 'EN10253'],
    business_profile: '意大利北部工业管道贸易商，服务化工与食品级产线，年进口量约 300 吨。',
    risk_notes_360: 'PED 文件需第三方见证，交期压力集中在 11 月。',
    competitor_info: '土耳其 Erne 在欧盟有现货库存，交期优势明显。',
    contacts: [
      {
        name: '李鑫',
        title: '外贸经理',
        email: 'xin.li@xinda-fittings.it',
        phone: '+39-02-5501-8820',
        language: '英语',
        is_primary: true,
        notes: '华人采购，中文沟通更顺畅，关注 PED 文件完整性。',
      },
    ],
    follow_ups: [
      { title: '确认 PED 见证机构与费用分摊', due_days: -1, status: '待跟进', remark: '客户希望我方承担 50%' },
      { title: '补发意大利语铭牌样稿', due_days: 5, status: '待跟进', remark: '' },
    ],
    timeline: [
      { kind: 'doc', summary: '上传 PED 证书扫描件（2026 版）', days_ago: 6 },
      { kind: 'quote', summary: '首版报价已发送（CIF 热那亚）', days_ago: 6 },
    ],
  },
  {
    key: 'ht2',
    name: '孟村恒通法兰管件厂',
    company_type: '规上制造',
    industry: '法兰制造',
    region: '德国 · 汉堡',
    contact_name: '王恒通',
    contact_title: '厂长',
    contact_phone: '+49-40-7788-1102',
    source: '老客户转介绍',
    stage: '需求确认',
    lifecycle_stage: '意向',
    intent_level: '中',
    deal_probability: 40,
    intent_product: '对焊法兰出口',
    budget_estimate: '48万',
    key_requirements:
      'DIN EN 1092-1 PN16 对焊法兰，碳钢 P250GH，要求 100% 超声波探伤记录。',
    follow_up_records: '9/30 老客户引荐，已发送工厂能力清单；10/09 电话沟通探伤标准口径。',
    next_follow_up_days: 1,
    created_days_ago: 14,
    tags: ['转介绍', 'EN1092', '探伤记录'],
    business_profile: '德国汉堡管道配件批发商，客户以船厂与换热器厂为主。',
    risk_notes_360: '要求 100% UT，需确认我方探伤产能是否排得开。',
    competitor_info: '本地德厂价格高 18%，但交期仅 2 周。',
    contacts: [
      {
        name: '王恒通',
        title: '厂长',
        email: 'hengtong.wang@ht-flange.de',
        phone: '+49-40-7788-1102',
        language: '英语',
        is_primary: true,
        notes: '技术型买家，关注探伤报告与材质追溯。',
      },
    ],
    follow_ups: [
      { title: '回复 100% UT 产能与加价方案', due_days: 1, status: '待跟进', remark: '附第三方探伤机构名单' },
    ],
    timeline: [{ kind: 'note', summary: '老客户转介绍，建立客户档案', days_ago: 14 }],
  },
  {
    key: 'bh',
    name: '沧州渤海高压管件有限公司',
    company_type: '规上制造',
    industry: '高压管件',
    region: '沙特 · 达曼',
    contact_name: '赵海涛',
    contact_title: '采购总监',
    contact_phone: '+966-13-8820-4471',
    source: '阿里国际站询盘',
    stage: '成交签约',
    lifecycle_stage: '落地',
    intent_level: '高',
    deal_probability: 90,
    intent_product: '高压合金管件出口',
    budget_estimate: '260万',
    key_requirements:
      'ASTM A234 WP11 高压弯头，Sch80，需 SABER 认证与阿美项目供应商备案。',
    follow_up_records:
      '8/28 首轮询盘；9/15 完成 SABER 资料；10/02 签 PI，定金 30% 已到账。',
    next_follow_up_days: 6,
    created_days_ago: 62,
    tags: ['阿里询盘', 'SABER', '阿美项目'],
    business_profile: '沙特东部省油气工程配套商，主接阿美与 SABER 认证项目。',
    risk_notes_360: 'SABER 证书到期需续；尾款信用证条款待银行确认。',
    competitor_info: '韩国 SUNGIL 同期在谈，价格高 9% 但认证齐全。',
    contacts: [
      {
        name: '赵海涛',
        title: '采购总监',
        email: 'haitao.zhao@bohai-pipe.sa',
        phone: '+966-13-8820-4471',
        language: '英语',
        is_primary: true,
        notes: '决策人，付款走 LC，要求单证零差错。',
      },
      {
        name: 'Faisal Al-Harbi',
        title: '项目采购',
        email: 'faisal.h@bohai-pipe.sa',
        phone: '+966-13-8820-4488',
        language: '英语',
        is_primary: false,
        notes: '对接阿美项目现场，负责到货验收。',
      },
    ],
    follow_ups: [
      { title: '跟进定金到账与生产排期', due_days: 6, status: '待跟进', remark: '定金 78 万已到账' },
      { title: 'SABER 证书续期', due_days: -6, status: '已完成', remark: '' },
    ],
    timeline: [
      { kind: 'deal', summary: '签订 PI（260 万 / USD 结算）', days_ago: 9 },
      { kind: 'stage', summary: '生命周期推进至「落地」', days_ago: 9 },
      { kind: 'doc', summary: 'SABER 认证文件归档', days_ago: 16 },
    ],
  },
  {
    key: 'xy',
    name: '孟村兴业弯头制造有限公司',
    company_type: '其他',
    industry: '弯头制造',
    region: '波兰 · 华沙',
    contact_name: '刘兴业',
    contact_title: '销售总监',
    contact_phone: '+48-22-1180-6650',
    source: 'LinkedIn 开发',
    stage: '初步接触',
    lifecycle_stage: '线索',
    intent_level: '低',
    deal_probability: 20,
    intent_product: '碳钢弯头出口',
    budget_estimate: '24万',
    key_requirements: '初步了解 CIS 地区分销需求，规格待定，关注价格区间与最小起订量。',
    follow_up_records: '10/11 LinkedIn 首次触达，已发送公司简介与产品目录 PDF。',
    next_follow_up_days: 3,
    created_days_ago: 4,
    tags: ['LinkedIn', '中东欧', '待培育'],
    business_profile: '波兰管件分销商，覆盖波兰、捷克、立陶宛三国。',
    risk_notes_360: '需求尚不明确，先建立联系再判断是否值得投入样品。',
    competitor_info: '暂未掌握。',
    contacts: [
      {
        name: '刘兴业',
        title: '销售总监',
        email: 'xingye.liu@xingye-elbow.pl',
        phone: '+48-22-1180-6650',
        language: '英语',
        is_primary: true,
        notes: '首次触达，回复较慢，建议邮件 + LinkedIn 双通道。',
      },
    ],
    follow_ups: [
      { title: '二次触达：发产品目录', due_days: 3, status: '待跟进', remark: '附最小起订量说明' },
    ],
    timeline: [{ kind: 'note', summary: 'LinkedIn 首次触达，建立客户档案', days_ago: 4 }],
  },
  {
    key: 'zg',
    name: '沧州中钢管道装备有限公司',
    company_type: '规上制造',
    industry: '管道装备',
    region: '土耳其 · 伊斯坦布尔',
    contact_name: '陈中钢',
    contact_title: '总经理',
    contact_phone: '+90-212-4650-7788',
    source: '广交会老客户',
    stage: '商务谈判',
    lifecycle_stage: '洽谈',
    intent_level: '高',
    deal_probability: 60,
    intent_product: '合金钢管件出口',
    budget_estimate: '150万',
    key_requirements:
      'A234 WP22 三通与异径管，DN80-DN300，需第三方 SGS 见证与土耳其语装箱单。',
    follow_up_records:
      '9/08 广交会现场沟通；9/30 完成 SGS 预审；10/10 就价格与账期进行第二轮谈判。',
    next_follow_up_days: -2,
    created_days_ago: 40,
    tags: ['广交会', 'SGS见证', '合金钢'],
    business_profile: '土耳其管道装备贸易商，服务当地炼化与电厂检修项目。',
    risk_notes_360: '要求 45 天账期，与公司政策冲突，需审批。',
    competitor_info: '乌克兰 Interpipe 有本土服务优势。',
    contacts: [
      {
        name: '陈中钢',
        title: '总经理',
        email: 'zhonggang.chen@zg-piping.tr',
        phone: '+90-212-4650-7788',
        language: '英语',
        is_primary: true,
        notes: '价格谈判强硬，重视 SGS 见证的独立性。',
      },
    ],
    follow_ups: [
      { title: '第二轮价格与账期谈判', due_days: -2, status: '待跟进', remark: '目标降价 3%，账期 45 天' },
    ],
    timeline: [
      { kind: 'stage', summary: '生命周期推进至「洽谈」', days_ago: 11 },
      { kind: 'doc', summary: 'SGS 见证报告（预审）归档', days_ago: 12 },
    ],
  },
  {
    key: 'st',
    name: '孟村三通管件科技有限公司',
    company_type: '其他',
    industry: '管件制造',
    region: '越南 · 胡志明',
    contact_name: '孙三通',
    contact_title: '外贸专员',
    contact_phone: '+84-28-3822-9910',
    source: 'Facebook 询盘',
    stage: '需求确认',
    lifecycle_stage: '已开发',
    intent_level: '中',
    deal_probability: 35,
    intent_product: '不锈钢三通出口',
    budget_estimate: '32万',
    key_requirements: '304 不锈钢等径三通 DN25-DN80，先要 200 件试单，看重到岸价。',
    follow_up_records: '10/02 收到询盘，已核价；10/10 客户要求提供 CIF 胡志明报价。',
    next_follow_up_days: 2,
    created_days_ago: 11,
    tags: ['社媒询盘', '试单', 'CIF胡志明'],
    business_profile: '越南本地五金分销商，试单意愿强，价格优先。',
    risk_notes_360: '试单量小，需核算海运拼箱成本是否划算。',
    competitor_info: '越南本地厂价格低，但规格不全。',
    contacts: [
      {
        name: '孙三通',
        title: '外贸专员',
        email: 'santong.sun@st-fittings.vn',
        phone: '+84-28-3822-9910',
        language: '英语',
        is_primary: true,
        notes: '执行层，需先说服其上级。',
      },
    ],
    follow_ups: [{ title: '报 CIF 胡志明拼箱价', due_days: 2, status: '待跟进', remark: '含 200 件试单' }],
    timeline: [{ kind: 'quote', summary: '首版 FOB 报价已发送', days_ago: 5 }],
  },
  {
    key: 'ly',
    name: '沧州龙源管业有限公司',
    company_type: '规上制造',
    industry: '管材管件',
    region: '巴西 · 圣保罗',
    contact_name: '周龙',
    contact_title: '董事长',
    contact_phone: '+55-11-3044-7722',
    source: '巴西代理商推荐',
    stage: '方案报价',
    lifecycle_stage: '方案',
    intent_level: '中',
    deal_probability: 50,
    intent_product: '碳钢管件配套出口',
    budget_estimate: '95万',
    key_requirements:
      'ASTM A106 无缝管 + A234 WPB 管件配套，需 INMETRO 合规与葡萄牙语技术文件。',
    follow_up_records: '9/12 代理商推荐；9/28 提交配套方案；10/09 客户在等最终价格表。',
    next_follow_up_days: 4,
    created_days_ago: 30,
    tags: ['代理推荐', 'INMETRO', '配套方案'],
    business_profile: '巴西圣保罗管道工程总包，年采购管材管件约 400 万美元。',
    risk_notes_360: 'INMETRO 认证周期长，可能影响首单节点。',
    competitor_info: '巴西本地经销商库存充足，需打价格差。',
    contacts: [
      {
        name: '周龙',
        title: '董事长',
        email: 'long.zhou@ly-pipe.br',
        phone: '+55-11-3044-7722',
        language: '葡萄牙语',
        is_primary: true,
        notes: '只在中国代理陪同下沟通，需代理同步跟进。',
      },
    ],
    follow_ups: [{ title: '提交最终价格表（含 INMETRO 费用）', due_days: 4, status: '待跟进', remark: '' }],
    timeline: [{ kind: 'doc', summary: '配套方案 V1.2 已发送', days_ago: 13 }],
  },
  {
    key: 'ys',
    name: '孟村永盛封头管件有限公司',
    company_type: '其他',
    industry: '封头管件',
    region: '美国 · 休斯顿',
    contact_name: '吴永盛',
    contact_title: '采购经理',
    contact_phone: '+1-713-6602-8899',
    source: '海关数据挖掘',
    stage: '初步接触',
    lifecycle_stage: '线索',
    intent_level: '低',
    deal_probability: 15,
    intent_product: '封头与管件出口',
    budget_estimate: '18万',
    key_requirements: '关注 ASME 认证封头，目前在比价阶段，暂无明确项目。',
    follow_up_records: '10/12 海关数据挖掘后首次邮件触达，未回复。',
    next_follow_up_days: 7,
    created_days_ago: 2,
    tags: ['海关数据', 'ASME', '冷线索'],
    business_profile: '美国墨西哥湾沿岸管道库存商，主要为油气检修项目备货。',
    risk_notes_360: '冷线索，回复率低；需先确认对方是否有 ASME 采购需求。',
    competitor_info: '本地封头厂交期短，价格高。',
    contacts: [
      {
        name: '吴永盛',
        title: '采购经理',
        email: 'yongsheng.wu@ys-head.us',
        phone: '+1-713-6602-8899',
        language: '英语',
        is_primary: true,
        notes: '未回复首封邮件，计划一周后电话跟进。',
      },
    ],
    follow_ups: [{ title: '电话跟进首封邮件', due_days: 7, status: '待跟进', remark: '注意时差（CST）' }],
    timeline: [{ kind: 'note', summary: '海关数据挖掘，建立客户档案', days_ago: 2 }],
  },
];

/** 生成 ISO 时间字符串（相对当前时间偏移若干天） */
function isoOffsetDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/** YYYY-MM-DD（跟进出口径与后端 todayLocal 一致，只比较日期部分） */
function dateOffsetDays(days: number): string {
  return isoOffsetDays(days).slice(0, 10);
}

interface SeedStats {
  customers: number;
  contacts: number;
  followUps: number;
  timeline: number;
  skipped: number;
}

/**
 * 播种 CRM 演示数据（幂等）。
 *
 * @param ownerUserId 归属用户 ID
 * @param dryRun 只统计不写库
 */
export function seedCrmDemo(ownerUserId: string, dryRun = false): SeedStats {
  const db = getDb();
  const stats: SeedStats = {
    customers: 0,
    contacts: 0,
    followUps: 0,
    timeline: 0,
    skipped: 0,
  };

  const findCustomer = db.prepare(
    `SELECT id FROM crm_customers
      WHERE owner_user_id = ? AND name = ? AND is_demo = 1 AND deleted_at IS NULL
      LIMIT 1`,
  );
  const insertCustomer = db.prepare(
    `INSERT INTO crm_customers (
       id, owner_user_id, name, company_type, industry, region,
       contact_name, contact_title, contact_phone, source, stage,
       intent_product, budget_estimate, key_requirements, follow_up_records,
       next_follow_up_at, tags, attachments, is_demo,
       created_at, updated_at, business_profile, decision_chain, comm_records,
       risk_notes_360, competitor_info, intent_level, deal_probability,
       lifecycle_stage, stage_history, deleted_at
     ) VALUES (
       ?, ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?, ?, ?,
       ?, ?, '[]', 1,
       ?, ?, ?, '[]', '[]',
       ?, ?, ?, ?,
       ?, ?, NULL
     )`,
  );
  const insertContact = db.prepare(
    `INSERT INTO crm_contacts (
       id, customer_id, owner_user_id, name, title, email, phone,
       language, is_primary, notes, created_by, created_at, updated_at, deleted_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  );
  const insertFollowUp = db.prepare(
    `INSERT INTO crm_follow_ups (
       id, owner_user_id, customer_id, title, due_at, status, done_at,
       remark, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertTimeline = db.prepare(
    `INSERT INTO crm_timeline_events (
       id, customer_id, owner_user_id, event_type, summary, detail,
       ref_module, ref_id, operator_kind, created_by, created_at
     ) VALUES (?, ?, ?, ?, ?, '', NULL, NULL, 'system', ?, ?)`,
  );

  for (const demo of DEMO_CUSTOMERS) {
    const existing = findCustomer.get(ownerUserId, demo.name) as
      | { id: string }
      | undefined;
    if (existing) {
      stats.skipped += 1;
      continue;
    }

    const customerId = `demo-crm-${demo.key}`;
    const createdAt = isoOffsetDays(-demo.created_days_ago);

    if (dryRun) {
      stats.customers += 1;
      stats.contacts += demo.contacts.length;
      stats.followUps += demo.follow_ups.length;
      stats.timeline += demo.timeline.length;
      continue;
    }

    insertCustomer.run(
      customerId,
      ownerUserId,
      demo.name,
      demo.company_type,
      demo.industry,
      demo.region,
      demo.contact_name,
      demo.contact_title,
      demo.contact_phone,
      demo.source,
      demo.stage,
      demo.intent_product,
      demo.budget_estimate,
      demo.key_requirements,
      demo.follow_up_records,
      demo.next_follow_up_days === null
        ? null
        : dateOffsetDays(demo.next_follow_up_days),
      JSON.stringify(demo.tags),
      createdAt,
      createdAt,
      demo.business_profile,
      demo.risk_notes_360,
      demo.competitor_info,
      demo.intent_level,
      demo.deal_probability,
      demo.lifecycle_stage,
      JSON.stringify([{ stage: demo.lifecycle_stage, at: createdAt, note: '演示数据初始化' }]),
    );
    stats.customers += 1;

    demo.contacts.forEach((contact, i) => {
      insertContact.run(
        `demo-crm-${demo.key}-c${i + 1}`,
        customerId,
        ownerUserId,
        contact.name,
        contact.title,
        contact.email,
        contact.phone,
        contact.language,
        contact.is_primary ? 1 : 0,
        contact.notes,
        ownerUserId,
        createdAt,
        createdAt,
      );
      stats.contacts += 1;
    });

    demo.follow_ups.forEach((task, i) => {
      const dueAt = dateOffsetDays(task.due_days);
      insertFollowUp.run(
        `demo-crm-${demo.key}-f${i + 1}`,
        ownerUserId,
        customerId,
        task.title,
        dueAt,
        task.status,
        task.status === '已完成' ? isoOffsetDays(Math.min(task.due_days, 0)) : null,
        task.remark,
        ownerUserId,
        createdAt,
        createdAt,
      );
      stats.followUps += 1;
    });

    demo.timeline.forEach((event, i) => {
      insertTimeline.run(
        `demo-crm-${demo.key}-t${i + 1}`,
        customerId,
        ownerUserId,
        event.kind,
        event.summary,
        ownerUserId,
        isoOffsetDays(-event.days_ago),
      );
      stats.timeline += 1;
    });
  }

  return stats;
}

/**
 * 清理本脚本写入的演示数据（只删 is_demo = 1 的客户及其挂载记录）。
 *
 * @param ownerUserId 归属用户 ID
 * @param dryRun 只统计不写库
 */
export function clearCrmDemo(
  ownerUserId: string,
  dryRun = false,
): { customers: number; contacts: number; followUps: number; timeline: number } {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id FROM crm_customers WHERE owner_user_id = ? AND is_demo = 1`,
    )
    .all(ownerUserId) as Array<{ id: string }>;
  const ids = rows.map((r) => r.id);

  const counts = { customers: ids.length, contacts: 0, followUps: 0, timeline: 0 };
  if (ids.length === 0) return counts;

  const placeholders = ids.map(() => '?').join(',');
  const countRelated = (table: string): number => {
    const row = db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE customer_id IN (${placeholders})`)
      .get(...ids) as { n: number } | undefined;
    return row?.n ?? 0;
  };

  counts.contacts = countRelated('crm_contacts');
  counts.followUps = countRelated('crm_follow_ups');
  counts.timeline = countRelated('crm_timeline_events');
  if (dryRun) return counts;

  db.prepare(`DELETE FROM crm_contacts WHERE customer_id IN (${placeholders})`).run(...ids);
  db.prepare(`DELETE FROM crm_follow_ups WHERE customer_id IN (${placeholders})`).run(...ids);
  db.prepare(`DELETE FROM crm_timeline_events WHERE customer_id IN (${placeholders})`).run(...ids);
  db.prepare(`DELETE FROM crm_customers WHERE id IN (${placeholders})`).run(...ids);
  return counts;
}

function parseArgs(argv: string[]): {
  clear: boolean;
  dryRun: boolean;
  username: string;
} {
  // 默认 dry-run：不加 --write / --apply 时只统计不落库，避免误执行污染演示库。
  const args = { clear: false, dryRun: true, username: 'admin' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--clear') args.clear = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--write' || arg === '--apply') args.dryRun = false;
    else if (arg === '--user' || arg === '--username') {
      const value = argv[i + 1];
      if (value && !value.startsWith('--')) {
        args.username = value;
        i += 1;
      }
    } else if (arg.startsWith('--user=')) {
      args.username = arg.slice('--user='.length) || 'admin';
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法：npx tsx scripts/seed-crm-demo.ts [--write] [--user <username>] [--dry-run] [--clear]',
          '',
          '默认 dry-run（只统计、不写库）；真正落库必须显式加 --write。',
          '  --write        真正写库（--apply 同义）',
          '  --user <name>  归属用户（默认 admin）',
          '  --dry-run      显式声明只统计不写库（默认行为）',
          '  --clear        清理演示客户及其联系人 / 跟进 / 时间线（同样需 --write 才落库）',
        ].join('\n'),
      );
      process.exit(0);
    }
  }
  return args;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  initDatabase();
  const db = getDb();

  const user = db
    .prepare('SELECT id, username FROM users WHERE username = ? LIMIT 1')
    .get(args.username) as { id: string; username: string } | undefined;
  if (!user) {
    console.error(`找不到用户「${args.username}」，请用 --user 指定已有账号。`);
    process.exit(1);
  }

  if (args.clear) {
    const removed = clearCrmDemo(user.id, args.dryRun);
    console.log(
      `${args.dryRun ? '[dry-run] 将清理' : '已清理'}：客户 ${removed.customers} · 联系人 ${removed.contacts} · 跟进 ${removed.followUps} · 时间线 ${removed.timeline}`,
    );
    return;
  }

  const stats = seedCrmDemo(user.id, args.dryRun);
  console.log(
    `${args.dryRun ? '[dry-run] 将写入' : '已写入'}（归属 ${user.username}）：客户 ${stats.customers} · 联系人 ${stats.contacts} · 跟进 ${stats.followUps} · 时间线 ${stats.timeline}`,
  );
  if (stats.skipped > 0) {
    console.log(`跳过已存在的演示客户 ${stats.skipped} 条（幂等）。`);
  }
  if (!args.dryRun && stats.customers > 0) {
    console.log('提示：刷新 CRM 页面即可看到 KPI、生命周期与地区分布。');
  }
}

// 只在「直接执行」时跑 main：被其他模块 import 时不得产生任何写库副作用。
const isDirectRun =
  !!process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectRun) void main();
