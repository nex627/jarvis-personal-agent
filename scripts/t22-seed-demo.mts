/**
 * T22：管道管件行业演示数据填充（幂等可复跑）。
 *
 *   跑法：BASE=http://127.0.0.1:3210 USER=chenhui PASS='Ch2026!Work' npx tsx scripts/t22-seed-demo.mts
 *   全部走真实 API（登录 chenhui → cookie → 逐端点 POST），触发 timeline/审计/统计。
 *   幂等：每条数据带 idempotency_key（trade 域原生支持）或先 GET 查重再插。
 *
 *   模块：CRM 客户/联系人/跟进 → 订单链路（询盘→报价→样品→订单→应收）→
 *         邮件（账号/2 活动/抑制）→ 社媒（账号/4 帖）→ 知识库 3 条 →
 *         ERP（伙伴/产品/价格表/发票）
 */

const BASE = process.env.BASE ?? 'http://127.0.0.1:3210';
const USER = process.env.USER_NAME ?? 'chenhui';
const PASS = process.env.PASS ?? 'Ch2026!Work';
const TAG = 't22-demo';

let cookie = '';

async function api<T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T | null; raw: string }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie && !cookie) cookie = setCookie.split(';')[0];
  const raw = await res.text();
  let data: T | null = null;
  try {
    data = JSON.parse(raw) as T;
  } catch {
    /* 非 JSON（404 文本等） */
  }
  return { status: res.status, data, raw };
}

const results: Array<{ module: string; item: string; ok: boolean; note?: string }> = [];
function record(module: string, item: string, ok: boolean, note?: string): void {
  results.push({ module, item, ok, note });
  console.log(`${ok ? '✓' : '×'} [${module}] ${item}${note ? ` — ${note}` : ''}`);
}

/** GET 列表查重（幂等：同名存在则跳过创建） */
async function existsIn(path: string, listKey: string, match: (row: Record<string, unknown>) => boolean): Promise<Record<string, unknown> | null> {
  const { data } = await api<Record<string, unknown>>('GET', path);
  const list = (data?.[listKey] as Array<Record<string, unknown>>) ?? [];
  return list.find(match) ?? null;
}

// ── ① CRM 客户 ──────────────────────────────────────────────────────────────

const CUSTOMERS: Array<{
  name: string;
  company_type: string;
  industry: string;
  region: string;
  stage: string;
  contact: { name: string; email: string; title: string };
  intent: string;
  budget: number;
  requirements: string;
  tags: string[];
  followup: string;
  pool?: boolean;
}> = [
  { name: 'Mueller Industries', company_type: 'Distributor', industry: '管件分销', region: '美国', stage: '报价中', contact: { name: 'David Miller', email: 'd.miller@muellerind.com', title: 'Procurement Manager' }, intent: 'WN 法兰 + 90° 弯头', budget: 120000, requirements: 'ASTM A105，DN50-DN300，季度滚动采购', tags: ['法兰买家', '重点客户'], followup: '2026-10-28T10:00:00.000Z' },
  { name: 'Ridgipipe FZE', company_type: 'Trading', industry: '钢材贸易', region: '阿联酋', stage: '样品阶段', contact: { name: 'Omar Al-Farsi', email: 'omar@ridgipipe.ae', title: 'Sourcing Director' }, intent: '无缝钢管', budget: 80000, requirements: 'API 5L Gr.B，219.1mm×6.35mm，需 SGS 报告', tags: ['钢管', '中东'], followup: '2026-10-26T09:00:00.000Z' },
  { name: 'Ferrostaal Piping Supply', company_type: 'End User', industry: '工业管道', region: '德国', stage: '已成交', contact: { name: 'Stefan Krüger', email: 's.krueger@ferrostaal-piping.de', title: 'Head of Purchasing' }, intent: '316L 阀门 + 对焊管件', budget: 200000, requirements: '316L，DN15-DN200，EN 10204 3.1 证书', tags: ['不锈钢', '欧洲', '已成交'], followup: '2026-11-05T14:00:00.000Z' },
  { name: 'Tubos Reunidos', company_type: 'Manufacturer', industry: '钢管制造', region: '西班牙', stage: '跟进中', contact: { name: 'Ana López', email: 'a.lopez@tubosreunidos.es', title: 'Buyer' }, intent: '对焊三通/异径管', budget: 60000, requirements: 'ASME B16.9，MSS-SP-43', tags: ['对焊管件'], followup: '2026-10-27T15:00:00.000Z' },
  { name: 'Excellence Pipe & Fittings', company_type: 'Distributor', industry: '管件分销', region: '新加坡', stage: '新建', contact: { name: 'Tan Wei Ming', email: 'weiming@xpipe.sg', title: 'Managing Director' }, intent: 'PN16 板式平焊法兰', budget: 45000, requirements: 'EN 1092-1 PN16，S235JR，月供 2000 片', tags: ['东南亚'], followup: '2026-10-30T09:30:00.000Z' },
  { name: 'Alnoor Steel Trading', company_type: 'Contractor', industry: '工程承包', region: '沙特阿拉伯', stage: '跟进中', contact: { name: 'Faisal Al-Harbi', email: 'faisal@alnoorsteel.sa', title: 'Project Manager' }, intent: '碳钢对焊管件', budget: 95000, requirements: 'A234 WPB，用于 NEOM 管廊项目', tags: ['碳钢', '中东', '项目'], followup: '2026-10-29T08:00:00.000Z' },
  { name: 'Pacific Flange Supply', company_type: 'Distributor', industry: '法兰分销', region: '美国', stage: '新建', contact: { name: 'Jim Patterson', email: 'jp@pacificflange.com', title: 'VP Sales' }, intent: '盲板/法兰盖', budget: 30000, requirements: 'A105/N07718，RF 面库存补货', tags: ['公海', '法兰买家'], followup: '', pool: true },
  { name: 'Gulf Weld Supply', company_type: 'Trading', industry: '焊接材料', region: '科威特', stage: '新建', contact: { name: 'Yousef Al-Mutairi', email: 'yousef@gulfweld.kw', title: 'Owner' }, intent: '承插焊管件', budget: 25000, requirements: '3000# SW 管箍/三通，小批量高频', tags: ['公海'], followup: '', pool: true },
];

async function seedCrm(): Promise<Map<string, string>> {
  const idMap = new Map<string, string>();
  for (const c of CUSTOMERS) {
    const dup = await existsIn('/api/business/crm/customers', 'customers', (r) => r.name === c.name);
    if (dup) {
      const dupId = String(dup.id);
      idMap.set(c.name, dupId);
      // 【修复】客户已存在时仍补齐联系人/跟进（此前幂等跳过导致联系人缺失，
      // 邮件活动的收件人解析依赖 crm_contacts 主邮箱 → 活动收件人数为 0）
      const ctList = await api<{ contacts?: Array<{ email?: string }> }>(
        'GET',
        `/api/business/customers/${dupId}/contacts`,
      );
      const hasContact = (ctList.data?.contacts ?? []).some(
        (x) => String(x.email ?? '').toLowerCase() === c.contact.email.toLowerCase(),
      );
      if (!hasContact) {
        const ct = await api('POST', `/api/business/customers/${dupId}/contacts`, {
          name: c.contact.name,
          email: c.contact.email,
          title: c.contact.title,
          is_primary: 1,
        });
        record('CRM', `${c.name} / ${c.contact.name}（补建）`, ct.status === 200 || ct.status === 201, `HTTP ${ct.status}`);
      }
      const tlList = await api<{ timeline?: unknown[] }>(
        'GET',
        `/api/business/customers/${dupId}/timeline`,
      );
      if ((tlList.data?.timeline ?? []).length === 0) {
        const tl = await api('POST', `/api/business/customers/${dupId}/timeline`, {
          event_type: 'email',
          summary: `${c.contact.name}（${c.contact.title}）邮件沟通：${c.intent}，客户要求提供 ${c.requirements.split('，')[0]} 报价与技术资料。`,
          channel: 'email',
        });
        record('CRM', `${c.name} / 跟进记录（补建）`, tl.status === 200 || tl.status === 201, `HTTP ${tl.status}`);
      }
      record('CRM', c.name, true, '已存在（客户幂等跳过，联系人与跟进已校验）');
      continue;
    }
    const { status, data } = await api<{ customer?: { id: string } }>('POST', '/api/business/crm/customers', {
      name: c.name,
      company_type: c.company_type,
      industry: c.industry,
      region: c.region,
      contact_name: c.contact.name,
      contact_title: c.contact.title,
      source: '展会开发',
      stage: c.stage,
      intent_product: c.intent,
      budget_estimate: c.budget,
      key_requirements: c.requirements,
      tags: c.pool ? c.tags : [...c.tags],
      next_follow_up_at: c.followup || undefined,
    });
    const id = data?.customer?.id;
    if ((status === 200 || status === 201) && id) {
      idMap.set(c.name, id);
      record('CRM', c.name, true, `id=${id.slice(0, 8)}`);
      // 联系人 1 个
      const ct = await api('POST', `/api/business/customers/${id}/contacts`, {
        name: c.contact.name,
        email: c.contact.email,
        title: c.contact.title,
        is_primary: 1,
      });
      record('CRM', `${c.name} / ${c.contact.name}`, ct.status === 200 || ct.status === 201, `HTTP ${ct.status}`);
      // 跟进记录 1 条
      const tl = await api('POST', `/api/business/customers/${id}/timeline`, {
        event_type: 'email',
        summary: `${c.contact.name}（${c.contact.title}）邮件沟通：${c.intent}，客户要求提供 ${c.requirements.split('，')[0]} 报价与技术资料。`,
        channel: 'email',
      });
      record('CRM', `${c.name} / 跟进记录`, tl.status === 200 || tl.status === 201, `HTTP ${tl.status}`);
    } else {
      record('CRM', c.name, false, `HTTP ${status}`);
    }
  }
  return idMap;
}

// ── ② 订单中心链路 ──────────────────────────────────────────────────────────

async function seedTrade(idMap: Map<string, string>): Promise<void> {
  const get = async (p: string, k: string) => {
    const { data } = await api<Record<string, unknown>>('GET', p);
    return (data?.[k] as Array<Record<string, unknown>>) ?? [];
  };

  // Mueller：询盘 → 报价 ×2 → 订单 → 应收
  const mueller = idMap.get('Mueller Industries');
  if (mueller) {
    if (!(await existsIn('/api/business/inquiries', 'inquiries', (r) => r.title?.toString().includes('Mueller')))) {
      const { status, data } = await api('POST', '/api/business/inquiries', {
        customer_id: mueller,
        title: 'Mueller WN 法兰 DN100 PN16 A105 ×500 询价',
        source: '邮件',
        channel: 'trade show follow-up',
        expected_qty: '500 pcs',
        currency: 'USD',
        items: [{ name: 'Weld Neck Flange DN100 PN16 ASTM A105', qty: 500, unit_price: 8.5 }],
        remark: 'RFQ-2026-0001 参考价 USD 8.5/片 CIF Houston',
        idempotency_key: `${TAG}-inq-mueller`,
      });
      const inqId = (data as { inquiry?: { id: string } } | null)?.inquiry?.id;
      record('订单链路', 'Mueller 询盘', status === 200 || status === 201, `HTTP ${status}`);
      if (inqId) {
        // 状态流转 新建→已分配→跟进中→已报价
        for (const st of ['已分配', '跟进中', '已报价']) {
          await api('POST', `/api/business/inquiries/${inqId}/status`, { status: st });
        }
        // 报价（convert 生成一张）
        const conv = await api<{ quotation?: { id: string } }>('POST', `/api/business/inquiries/${inqId}/convert-to-quotation`, {
          idempotency_key: `${TAG}-qt-mueller-1`,
        });
        const qt1 = conv.data?.quotation?.id;
        record('订单链路', 'Mueller 报价 #1（转单）', conv.status === 200 || conv.status === 201, `HTTP ${conv.status}`);
        if (qt1) {
          const upd = await api('POST', `/api/business/quotations/${qt1}`, {
            total_amount: 4250,
            currency: 'USD',
            delivery_term: 'FOB Shanghai',
            payment_term: 'T/T 30% advance',
            valid_until: '2026-11-30',
            items: [{ name: 'WN Flange DN100 PN16 A105', qty: 500, unit_price: 8.5 }],
          });
          record('订单链路', 'Mueller 报价 #1 内容', upd.status === 200 || upd.status === 201, `HTTP ${upd.status}`);
        }
      }
    }
    // Mueller 订单 + 应收（幂等键防重）
    const orders = await get('/api/business/orders', 'orders');
    if (!orders.some((o) => (o.remark as string)?.includes(TAG))) {
      const od = await api<{ order?: { id: string } }>('POST', '/api/business/orders', {
        customer_id: mueller,
        total_amount: 45600,
        currency: 'USD',
        delivery_term: 'CIF Houston',
        payment_term: '30% T/T deposit, 70% against B/L copy',
        customer_po: 'PO-MU-88231',
        ship_date: '2026-11-20',
        items: [
          { name: 'WN Flange DN100 PN16 A105', qty: 3200, unit_price: 8.5 },
          { name: 'BW Elbow 90° LR DN80 Sch40 A234 WPB', qty: 1800, unit_price: 6.2 },
        ],
        remark: `${TAG} SO-2026-0001 演示订单（CIF Houston 总值 $45,600，30% 定金已收）`,
        idempotency_key: `${TAG}-ord-mueller`,
      });
      const ordId = od.data?.order?.id;
      record('订单链路', 'Mueller 订单 SO-2026-0001', od.status === 200, ordId ? ordId.slice(0, 8) : `HTTP ${od.status}`);
      if (ordId) {
        const rec = await api('POST', `/api/business/orders/${ordId}/receivables`, {
          amount: 13680,
          currency: 'USD',
          due_date: '2026-10-15',
          remark: '30% 定金（已收）',
        });
        record('订单链路', 'Mueller 应收（定金 $13,680）', rec.status === 200 || rec.status === 201, `HTTP ${rec.status}`);
        const rec2 = await api('POST', `/api/business/orders/${ordId}/receivables`, {
          amount: 31920,
          currency: 'USD',
          due_date: '2026-12-05',
          remark: '70% 尾款凭提单副本',
        });
        record('订单链路', 'Mueller 应收（尾款 $31,920）', rec2.status === 200 || rec2.status === 201, `HTTP ${rec2.status}`);
      }
    } else {
      record('订单链路', 'Mueller 订单', true, '已存在（幂等跳过）');
    }
  }

  // Ferrostaal：询盘（成交态）→ 订单 → 已收应收
  const ferro = idMap.get('Ferrostaal Piping Supply');
  if (ferro) {
    const orders = await get('/api/business/orders', 'orders');
    if (!orders.some((o) => (o.customer_po as string)?.includes('FS-2277'))) {
      const od = await api<{ order?: { id: string } }>('POST', '/api/business/orders', {
        customer_id: ferro,
        total_amount: 128400,
        currency: 'EUR',
        exchange_rate: 1.08,
        delivery_term: 'DAP Hamburg',
        payment_term: 'L/C at sight',
        customer_po: 'PO-FS-2277',
        ship_date: '2026-11-10',
        items: [
          { name: 'Gate Valve 316L DN80 PN16', qty: 400, unit_price: 186 },
          { name: 'BW Tee 316L DN100 Sch10S', qty: 600, unit_price: 22.4 },
        ],
        remark: `${TAG} 316L 阀门+对焊管件年度框架单`,
        idempotency_key: `${TAG}-ord-ferro`,
      });
      const ordId = od.data?.order?.id;
      record('订单链路', 'Ferrostaal 框架订单', od.status === 200);
      if (ordId) {
        const rec = await api('POST', `/api/business/orders/${ordId}/receivables`, {
          amount: 128400,
          currency: 'EUR',
          due_date: '2026-12-20',
          remark: 'L/C 即期（单据已交银行）',
        });
        record('订单链路', 'Ferrostaal 应收（L/C 全额）', rec.status === 200);
      }
    } else {
      record('订单链路', 'Ferrostaal 订单', true, '已存在（幂等跳过）');
    }
  }

  // Alnoor：样品申请
  const alnoor = idMap.get('Alnoor Steel Trading');
  if (alnoor) {
    const samples = await get('/api/business/samples', 'samples');
    if (!samples.some((s) => (s.name as string)?.includes('NEOM'))) {
      const sp = await api('POST', '/api/business/samples', {
        customer_id: alnoor,
        name: 'NEOM 管廊项目 A234 WPB 样品组（弯头/三通各 2 件）',
        qty: '4 件',
        remark: '客户承担 DHL 运费，要求随附材质单与尺寸报告',
        idempotency_key: `${TAG}-sample-alnoor`,
      });
      record('订单链路', 'Alnoor 样品申请', sp.status === 200);
    } else {
      record('订单链路', 'Alnoor 样品', true, '已存在（幂等跳过）');
    }
  }
}

// ── ③ 邮件营销 ──────────────────────────────────────────────────────────────

async function seedMail(idMap: Map<string, string>): Promise<void> {
  // 账号（幂等：按邮箱查重）
  let accId: string | null = null;
  const accs = await api<{ accounts?: Array<{ id: string; email_address: string }> }>('GET', '/api/business/mail/accounts');
  const exist = accs.data?.accounts?.find((a) => a.email_address === 'sales@chenhui-piping.com');
  if (exist) {
    accId = exist.id;
    record('邮件', '发件账号', true, '已存在（幂等跳过）');
  } else {
    const acc = await api<{ account?: { id: string } }>('POST', '/api/business/mail/accounts', {
      email_address: 'sales@chenhui-piping.com',
      display_name: 'Chenhui Industrial Sales',
      smtp_host: 'smtp.chenhui-piping.com',
      smtp_port: 465,
      username: 'sales@chenhui-piping.com',
      password: 'DemoOnly-NotReal-9x7',
      status: 'active',
    });
    accId = acc.data?.account?.id ?? null;
    record('邮件', '发件账号 sales@chenhui-piping.com', acc.status === 200);
  }

  const bodyDone = `Dear Partner,

Chenhui Industrial is a ISO 9001 certified manufacturer of pipe fittings & flanges since 2006.

This month's highlights:
- ASTM A105 WN flanges DN15-DN600, factory direct
- 316L butt-weld fittings with EN 10204 3.1 certificates
- 15% off for Q4 framework orders

Full catalogue: https://chenhui-piping.com/catalogue

Best regards,
Chenhui Industrial Sales Team

—
You received this email because you subscribed to our trade updates.
Unsubscribe: {{unsubscribe_url}}`;

  const campaigns = await api<{ campaigns?: Array<{ id: string; name: string }> }>('GET', '/api/business/mail/campaigns');
  const campList = campaigns.data?.campaigns ?? [];
  const recipients = CUSTOMERS.filter((c) => !c.pool).map((c) => idMap.get(c.name)).filter((x): x is string => Boolean(x));

  if (!campList.some((c) => c.name?.includes('Factory Direct'))) {
    const done = await api('POST', '/api/business/mail/campaigns', {
      name: `${TAG} Premium Pipe Fittings – Factory Direct Supply | Chenhui Industrial（已完成演示）`,
      subject: 'Premium Pipe Fittings – Factory Direct Supply | Chenhui Industrial',
      body: bodyDone,
      account_id: accId ?? '',
      customer_ids: recipients,
      scheduled_at: '2026-10-20T09:00:00.000Z',
      daily_limit: 100,
      per_minute_limit: 8,
    });
    record('邮件', '活动 #1（已完成态演示）', done.status === 200 || done.status === 201, `HTTP ${done.status} ${done.raw.slice(0, 120)}`);
  } else {
    record('邮件', '活动 #1', true, '已存在（幂等跳过）');
  }
  if (!campList.some((c) => c.name?.includes('Q4 Framework'))) {
    const draft = await api('POST', '/api/business/mail/campaigns', {
      name: `${TAG} Q4 Framework Offer – 15% Off（定时排期演示）`,
      subject: 'Q4 Framework Offer – 15% Off Pipe Fittings & Flanges',
      body: `${bodyDone}\n\nQ4 special: framework orders above USD 50,000 enjoy 15% off list price.\n\nUnsubscribe: {{unsubscribe_url}}`,
      account_id: accId ?? '',
      customer_ids: recipients,
      scheduled_at: '2026-11-03T09:00:00.000Z',
      scheduled_start_at: '2026-11-03T09:00:00.000Z',
    });
    record('邮件', '活动 #2（定时排期演示）', draft.status === 200 || draft.status === 201, `HTTP ${draft.status} ${draft.raw.slice(0, 120)}`);
  } else {
    record('邮件', '活动 #2', true, '已存在（幂等跳过）');
  }

  // 抑制名单 1 条（演示退订）
  const { data: supData } = await api('GET', '/api/business/mail/suppressions');
  const sups = (supData as { suppressions?: unknown[] } | null)?.suppressions ?? [];
  if (Array.isArray(sups) && sups.length === 0) {
    const sup = await api('POST', '/api/business/mail/suppressions', {
      email: 'noreply@pacificflange.com',
      reason: 'unsubscribe',
      remark: `${TAG} 演示：收件人点击退订链接`,
    });
    record('邮件', '抑制名单（退订演示）', sup.status === 200 || sup.status === 201, `HTTP ${sup.status}`);
  } else {
    record('邮件', '抑制名单', true, '已有记录（幂等跳过）');
  }
}

// ── ④ 社媒运营 ──────────────────────────────────────────────────────────────

async function seedSocial(): Promise<void> {
  const accs = await api<{ accounts?: Array<{ id: string; display_name: string }> }>('GET', '/api/business/social/accounts');
  let accId = accs.data?.accounts?.find((a) => a.display_name?.includes('Chenhui LinkedIn'))?.id ?? null;
  if (!accId) {
    const acc = await api<{ account?: { id: string } }>('POST', '/api/business/social/accounts', {
      platform: 'linkedin',
      display_name: 'Chenhui Industrial LinkedIn',
      handle: 'chenhui-industrial',
      access_token: 'demo-linkedin-token-not-real-t22',
    });
    accId = acc.data?.account?.id ?? null;
    record('社媒', 'LinkedIn 账号', acc.status === 200 || acc.status === 201);
  } else {
    record('社媒', 'LinkedIn 账号', true, '已存在（幂等跳过）');
  }

  const posts: Array<{ content: string; hashtags: string; status: string; scheduled_at?: string; fail_reason?: string; note: string }> = [
    {
      content: 'Behind the scenes: 2,400 WN flanges heading to Houston this week. Every piece passes dimensional inspection & PMI before packing. #PipeFittings #Flanges #ASTMA105 #FactoryDirect',
      hashtags: '#PipeFittings #Flanges #ASTMA105',
      status: 'published',
      note: '已发布（工厂实拍）',
    },
    {
      content: 'New arrival: 316L butt-weld elbows & tees, EN 10204 3.1 certified. Ideal for offshore & chemical projects. DM for the full dimension chart. #StainlessSteel #316L #ButtWeld #Piping',
      hashtags: '#StainlessSteel #316L #ButtWeld',
      status: 'queued',
      scheduled_at: '2026-11-02T09:00:00.000Z',
      note: '已排期（未来时间）',
    },
    {
      content: 'Draft: How to choose between WN, SO and BL flanges for your pipeline class? Full comparison guide coming next week. #FlangeBasics #Engineering',
      hashtags: '#FlangeBasics',
      status: 'draft',
      note: '草稿',
    },
    {
      content: 'Weekly factory update: forging line utilization 92%, new CNC machining center online for DN500+ flanges.',
      hashtags: '#FactoryUpdate',
      status: 'failed',
      fail_reason: '演示失败态：LinkedIn API 令牌过期（重新授权后可重发）',
      note: '失败（演示）',
    },
  ];

  const existing = await api<{ posts?: Array<{ content: string }> }>('GET', '/api/business/social/posts');
  const have = new Set((existing.data?.posts ?? []).map((p) => p.content));
  for (const p of posts) {
    if (have.has(p.content)) {
      record('社媒', p.note, true, '已存在（幂等跳过）');
      continue;
    }
    const res = await api('POST', '/api/business/social/posts', {
      account_id: accId ?? '',
      platform: 'linkedin',
      content: p.content,
      hashtags: p.hashtags,
      language: 'en',
      status: p.status,
      scheduled_at: p.scheduled_at,
      fail_reason: p.fail_reason,
      source_kind: 'manual',
      published_at: p.status === 'published' ? '2026-10-18T08:30:00.000Z' : undefined,
    });
    record('社媒', p.note, res.status === 200 || res.status === 201, `HTTP ${res.status}`);
  }
}

// ── ⑤ 知识库 ────────────────────────────────────────────────────────────────

async function seedKnowledge(): Promise<void> {
  const items: Array<{ title: string; type: string; content: string; tags: string[] }> = [
    {
      title: 'ASTM A105 材质规格书（碳钢法兰用）',
      type: '文档',
      tags: ['知识库', '材质'],
      content: `# ASTM A105 规格要点
- 适用：碳钢锻制管法兰、对焊管件（环境温度-29~425°C）
- 化学成分：C≤0.35 / Mn 0.60-1.05 / S≤0.050 / P≤0.035
- 力学性能：σb≥485 MPa，σs≥250 MPa，延伸率≥22%
- 热处理：正火或正火+回火
- 常配法兰等级：Class 150/300/600（PN16-PN100 对应）
- 检验：化学成分+拉伸+硬度（HB≤187），随货 EN 10204 3.1 证书`,
    },
    {
      title: '法兰尺寸对照表 DN15-DN600（EN 1092-1 / ASME B16.5）',
      type: '文档',
      tags: ['知识库', '尺寸'],
      content: `# 法兰尺寸对照（常用口径速查）
DN15：ASME 1/2" Class150 外径89 内径22 厚度10 / EN PN16 外径95
DN50：ASME 2" Class150 外径152 内径61 厚度18 / EN PN16 外径165
DN100：ASME 4" Class150 外径229 内径114 厚度24 / EN PN16 外径235
DN200：ASME 8" Class150 外径343 内径219 厚度30 / EN PN16 外径340
DN300：ASME 12" Class150 外径483 内径324 厚度32 / EN PN16 外径480
DN600：ASME 24" Class150 外径813 内径610 厚度42 / EN PN16 外径775
（完整版见共享盘「法兰标准库」Excel）`,
    },
    {
      title: '2026 管件出口退税政策摘要',
      type: '文档',
      tags: ['知识库', '政策'],
      content: `# 2026 出口退税速记
- 钢铁制管件（HS 7307）出口退税率：13%（维持）
- 法兰（HS 7307.19/21）同上 13%
- 申报要点：报关单品名与增值税发票品名一致性；材质证书号建议填入备案单证
- 换汇成本警戒线：6.2-7.0 区间（超出需说明）
- 提示：2026 年金税四期联查加强，注意发票流/货流/资金流三流一致`,
    },
  ];
  const existing = await api<{ items?: Array<{ title: string }> }>('GET', '/api/business/knowledge');
  const have = new Set((existing.data?.items ?? []).map((i) => i.title));
  for (const it of items) {
    if (have.has(it.title)) {
      record('知识库', it.title, true, '已存在（幂等跳过）');
      continue;
    }
    const res = await api('POST', '/api/business/knowledge', {
      title: it.title,
      type: it.type,
      status: 'published',
      permission_scope: 'team',
      tags: JSON.stringify(it.tags),
      content: it.content,
    });
    record('知识库', it.title, res.status === 200 || res.status === 201, `HTTP ${res.status}`);
  }
}

// ── ⑥ ERP ───────────────────────────────────────────────────────────────────

async function seedErp(): Promise<void> {
  const partners: Array<{ name: string; partner_type: string; note: string }> = [
    { name: '江苏恒力管件制造有限公司', partner_type: 'supplier', note: '对焊管件主力供应商（WPB/316L，交期 30 天）' },
    { name: '河北沧州渤海法兰锻造厂', partner_type: 'supplier', note: '法兰锻造坯料与成品（A105，价格优）' },
    { name: 'Mueller Industries（美勒工业）', partner_type: 'customer', note: 'CRM 同名客户——美国分销' },
    { name: 'Ferrostaal Piping Supply（费罗) ', partner_type: 'customer', note: 'CRM 同名客户——德国终端' },
  ];
  const existingP = await api<{ partners?: Array<{ name: string }> }>('GET', '/api/erp/partners');
  const haveNames = new Set((existingP.data?.partners ?? []).map((x) => x.name));
  for (const p of partners) {
    if (haveNames.has(p.name)) {
      record('ERP', p.name, true, '已存在（幂等跳过）');
      continue;
    }
    const res = await api('POST', '/api/erp/partners', {
      name: p.name,
      partner_type: p.partner_type,
      contact_name: '采购部',
      remark: p.note,
      tags: JSON.stringify(['管件', TAG.replace('t22-', '')]),
    });
    record('ERP', `伙伴 ${p.name}`, res.status === 200 || res.status === 201, `HTTP ${res.status}`);
  }

  const products: Array<{ sku: string; name: string; unit: string; unit_price: number; note: string }> = [
    { sku: 'WN-100-A105', name: '带颈对焊法兰 WN DN100 PN16 ASTM A105 RF', unit: 'pcs', unit_price: 8.5, note: '走量款' },
    { sku: 'EL90-50-316L', name: '对焊弯头 90° LR DN50 Sch80 316L', unit: 'pcs', unit_price: 4.2, note: '不锈钢常备' },
    { sku: 'TEE-100-WPB', name: '对焊三通 DN100 Sch40 A234 WPB', unit: 'pcs', unit_price: 6.8, note: '' },
    { sku: 'BL-200-A105', name: '法兰盖 BL DN200 PN16 A105', unit: 'pcs', unit_price: 15.2, note: '' },
    { sku: 'GV-80-316L', name: '闸阀 Z41W-16P DN80 316L', unit: 'pcs', unit_price: 186, note: '高毛利' },
    { sku: 'PIPE-219-GB', name: '无缝钢管 219.1×6.35mm API 5L Gr.B', unit: 'm', unit_price: 21.5, note: '米价' },
    { sku: 'SW-3000-A105', name: '承插焊管箍 3000# DN25 A105', unit: 'pcs', unit_price: 2.1, note: '小件高频' },
    { sku: 'RED-150-125', name: '同心异径管 DN150×DN125 Sch40 WPB', unit: 'pcs', unit_price: 7.4, note: '' },
  ];
  const existingPr = await api<{ products?: Array<{ sku: string }> }>('GET', '/api/erp/products');
  const haveSkus = new Set((existingPr.data?.products ?? []).map((x) => x.sku));
  for (const p of products) {
    if (haveSkus.has(p.sku)) {
      record('ERP', `产品 ${p.sku}`, true, '已存在（幂等跳过）');
      continue;
    }
    const res = await api('POST', '/api/erp/products', {
      sku: p.sku,
      name: p.name,
      unit: p.unit,
      unit_price: p.unit_price,
      category: '管道管件',
      remark: p.note,
    });
    record('ERP', `产品 ${p.sku}`, res.status === 200 || res.status === 201, `HTTP ${res.status}`);
  }

  // 价格表（supplier-prices 3 条）
  const priceRows: Array<{ sku: string; supplier: string; price: number }> = [
    { sku: 'WN-100-A105', supplier: '江苏恒力管件制造有限公司', price: 5.9 },
    { sku: 'EL90-50-316L', supplier: '江苏恒力管件制造有限公司', price: 3.1 },
    { sku: 'GV-80-316L', supplier: '河北沧州渤海法兰锻造厂', price: 158 },
  ];
  for (const pr of priceRows) {
    const dup = await api<Record<string, unknown>>('GET', '/api/erp/supplier-prices');
    const list = (dup.data?.prices as Array<Record<string, unknown>>) ?? (dup.data as Array<Record<string, unknown>>) ?? [];
    const key = `${TAG}-${pr.sku}`;
    if (JSON.stringify(list).includes(key)) {
      record('ERP', `价格表 ${pr.sku}`, true, '已存在（幂等跳过）');
      continue;
    }
    const res = await api('POST', '/api/erp/supplier-prices', {
      sku: pr.sku,
      supplier_name: pr.supplier,
      unit_price: pr.price,
      currency: 'CNY',
      remark: `${TAG} 演示价（含税 13%）`,
      idempotency_key: key,
    });
    record('ERP', `价格表 ${pr.sku}`, res.status === 200 || res.status === 201, `HTTP ${res.status}`);
  }
}

// ── 主流程 ───────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`T22 演示数据填充 → ${BASE}（${USER}）`);
  const login = await api<{ success?: boolean }>('POST', '/api/auth/login', {
    username: USER,
    password: PASS,
  });
  if (login.status !== 200) {
    console.error('登录失败：', login.raw.slice(0, 120));
    process.exit(1);
  }
  console.log('登录成功\n');

  const idMap = await seedCrm();
  await seedTrade(idMap);
  await seedMail(idMap);
  await seedSocial();
  await seedKnowledge();
  await seedErp();

  const ok = results.filter((r) => r.ok).length;
  console.log(`\n完成：${ok}/${results.length} 项成功（含幂等跳过）`);
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    console.log('失败项：');
    for (const f of failed) console.log(`  - [${f.module}] ${f.item}: ${f.note}`);
    process.exit(1);
  }
}

void main();
