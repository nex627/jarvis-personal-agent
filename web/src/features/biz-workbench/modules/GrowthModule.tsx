import { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Megaphone,
  MousePointerClick,
  Target,
  Users,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import { formatMoney, formatNumber } from '../helpers';
import {
  Card,
  CardHead,
  Metric,
  Pill,
  ProgressBar,
  ScopeBanner,
  TableWrap,
} from '../ui';
import { CAMPAIGNS, CHANNELS } from '../data';

export function GrowthModule({ ctx, sub }: { ctx: WorkbenchCtx; sub: string }) {
  if (sub === 'channels') return <ChannelBoard ctx={ctx} />;
  return <CampaignBoard ctx={ctx} />;
}

function CampaignBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const canSeeBudget = view.role === 'admin' || view.role === 'manager';
  const [status, setStatus] = useState('all');

  const campaigns = CAMPAIGNS.filter(
    (item) => status === 'all' || item.status === status,
  );
  const totalLeads = CAMPAIGNS.reduce((sum, item) => sum + item.leads, 0);
  const active = CAMPAIGNS.filter((item) => item.status === '进行中').length;
  const totalBudget = CAMPAIGNS.reduce((sum, item) => sum + item.budget, 0);
  const avgConversion =
    CAMPAIGNS.filter((item) => item.leads > 0).reduce(
      (sum, item) => sum + item.conversion,
      0,
    ) / Math.max(CAMPAIGNS.filter((item) => item.leads > 0).length, 1);

  const funnel = [
    { label: '新增线索', value: totalLeads, rate: 100 },
    { label: '有效商机', value: 96, rate: 36 },
    { label: '进入报价', value: 52, rate: 20 },
    { label: '成交客户', value: 21, rate: 8 },
  ];

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">MARKETING GROWTH</span>
          <h1>营销增长</h1>
          <p>
            活动、渠道与线索归因统一管理；从线索到成交的每一步都能回到客户与订单。
          </p>
        </div>
        <div className="bw-page-actions">
          <Pill tone={canSeeBudget ? 'green' : 'amber'}>
            {canSeeBudget ? '预算与 ROI 可见' : '预算数据受限'}
          </Pill>
        </div>
      </div>

      <ScopeBanner
        title={
          view.role === 'admin'
            ? '全公司营销视图'
            : view.role === 'manager'
              ? `本团队相关线索 · ${view.teamName}`
              : '线索与渠道概览'
        }
        text={
          canSeeBudget
            ? '可查看活动预算、线索、转化与 ROI；预算变更会写入审计记录。'
            : '当前角色可查看线索来源与转化趋势，活动预算与投放 ROI 仅对营销管理角色开放。'
        }
        tone={canSeeBudget ? 'green' : 'blue'}
      />

      <div className="bw-metrics">
        <Metric
          label="本月新增线索"
          value={formatNumber(totalLeads)}
          hint="较上月 +14.2%"
          tone="blue"
          icon={<Users size={15} />}
        />
        <Metric
          label="进行中活动"
          value={String(active)}
          hint="覆盖 3 个渠道"
          tone="green"
          icon={<Megaphone size={15} />}
        />
        <Metric
          label="平均转化率"
          value={`${avgConversion.toFixed(1)}%`}
          hint="线索 → 商机"
          tone="bronze"
          icon={<Target size={15} />}
        />
        <Metric
          label="活动预算"
          value={canSeeBudget ? formatMoney(totalBudget, true) : '••••'}
          hint={canSeeBudget ? '本月计划投入' : '仅营销管理可见'}
          tone="amber"
          icon={<MousePointerClick size={15} />}
        />
      </div>

      <div className="bw-split">
        <Card padded={false}>
          <div style={{ padding: '18px 18px 0' }}>
            <CardHead
              title="营销活动"
              subtitle="活动进度、线索与转化"
              action={
                <select
                  className="bw-select"
                  value={status}
                  onChange={(event) => setStatus(event.target.value)}
                  aria-label="按活动状态筛选"
                >
                  <option value="all">全部状态</option>
                  <option value="进行中">进行中</option>
                  <option value="待启动">待启动</option>
                  <option value="已结束">已结束</option>
                </select>
              }
            />
          </div>
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>活动</th>
                  <th>渠道</th>
                  <th>线索</th>
                  <th>转化率</th>
                  <th>ROI</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((campaign) => (
                  <tr key={campaign.id}>
                    <td>
                      <div className="bw-cell-main">
                        <span className="bw-doc-icon">
                          <Megaphone size={13} />
                        </span>
                        <div>
                          <span className="bw-cell-title">{campaign.name}</span>
                          <span className="bw-cell-sub">{campaign.period}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{campaign.channel}</span>
                    </td>
                    <td>
                      <span className="bw-cell-strong">
                        {formatNumber(campaign.leads)}
                      </span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">
                        {campaign.conversion ? `${campaign.conversion}%` : '—'}
                      </span>
                    </td>
                    <td>
                      {canSeeBudget ? (
                        <span className="bw-cell-strong">
                          {campaign.roi ? `${campaign.roi}×` : '—'}
                        </span>
                      ) : (
                        <span className="bw-cell-muted">••••</span>
                      )}
                    </td>
                    <td>
                      <Pill
                        tone={
                          campaign.status === '进行中'
                            ? 'green'
                            : campaign.status === '待启动'
                              ? 'blue'
                              : 'muted'
                        }
                        dot={campaign.status === '进行中'}
                      >
                        {campaign.status}
                      </Pill>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>

        <div className="bw-stack">
          <Card>
            <CardHead
              title="线索转化漏斗"
              subtitle="本月全渠道"
              action={<Pill tone="blue">归因完成</Pill>}
            />
            <div className="bw-pipeline">
              {funnel.map((stage) => (
                <div className="bw-pipeline-row" key={stage.label}>
                  <span>{stage.label}</span>
                  <div className="bw-pipeline-bar">
                    <i style={{ width: `${stage.rate}%` }} />
                  </div>
                  <em>{stage.value}</em>
                </div>
              ))}
            </div>
            <div className="bw-form-note" style={{ marginTop: 10 }}>
              线索归属按首次有效触达记录；销售离职或转岗后由主管重新分配。
            </div>
          </Card>

          <Card>
            <CardHead title="预算提示" subtitle="仅营销管理可见" />
            {canSeeBudget ? (
              <>
                <div className="bw-kv">
                  <span>已使用预算</span>
                  <strong>{formatMoney(totalBudget * 0.62, true)}</strong>
                </div>
                <div className="bw-kv">
                  <span>预算余额</span>
                  <strong>{formatMoney(totalBudget * 0.38, true)}</strong>
                </div>
                <div className="bw-kv">
                  <span>最高 ROI</span>
                  <strong>5.2× · 老客户复购激励计划</strong>
                </div>
                <div style={{ marginTop: 10 }}>
                  <ProgressBar value={62} tone="amber" label="预算使用率" />
                </div>
              </>
            ) : (
              <div className="bw-cost-hidden">
                <BarChart3 size={18} />
                <strong>预算与 ROI 不对当前角色开放</strong>
                <span>可在设置 → 账户与数据范围查看当前权限来源。</span>
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function ChannelBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const totalLeads = CHANNELS.reduce((sum, item) => sum + item.leads, 0);
  const totalDeals = CHANNELS.reduce((sum, item) => sum + item.deals, 0);
  const overall = ((totalDeals / Math.max(totalLeads, 1)) * 100).toFixed(1);
  const maxLeads = Math.max(...CHANNELS.map((item) => item.leads), 1);

  const monthly = useMemo(
    () => [
      { month: '6 月', leads: 268, deals: 34 },
      { month: '7 月', leads: 312, deals: 41 },
      { month: '8 月', leads: 296, deals: 37 },
      { month: '9 月', leads: 358, deals: 48 },
      { month: '10 月', leads: 402, deals: 51 },
      { month: '11 月', leads: 442, deals: 61 },
    ],
    [],
  );
  const maxMonthly = Math.max(...monthly.map((item) => item.leads), 1);

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">CHANNEL ATTRIBUTION</span>
          <h1>渠道分析</h1>
          <p>
            独立站、企业微信、社媒、邮件与展会的线索与成交归因；渠道动作可直接生成客户跟进。
          </p>
        </div>
        <div className="bw-page-actions">
          <Pill tone="blue">{view.role === 'admin' ? '全公司渠道' : '当前范围渠道'}</Pill>
        </div>
      </div>

      <ScopeBanner
        title="渠道归因与客户归属一致"
        text="渠道只记录来源与转化，不改变客户归属；销售能在客户详情里看到来源渠道与首次触达时间。"
        tone="blue"
      />

      <div className="bw-metrics">
        <Metric
          label="渠道线索"
          value={formatNumber(totalLeads)}
          hint="本月累计"
          tone="blue"
          icon={<Users size={15} />}
        />
        <Metric
          label="渠道成交"
          value={String(totalDeals)}
          hint="已转订单"
          tone="green"
          icon={<Target size={15} />}
        />
        <Metric
          label="整体转化率"
          value={`${overall}%`}
          hint="线索 → 成交"
          tone="bronze"
          icon={<BarChart3 size={15} />}
        />
        <Metric
          label="最佳渠道"
          value="企业微信"
          hint="转化率 21.3%"
          tone="amber"
          icon={<Megaphone size={15} />}
        />
      </div>

      <div className="bw-split">
        <Card padded={false}>
          <div style={{ padding: '18px 18px 0' }}>
            <CardHead
              title="渠道表现"
              subtitle="按线索量排序"
              action={<Pill tone="muted">本月</Pill>}
            />
          </div>
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>渠道</th>
                  <th>线索</th>
                  <th>成交</th>
                  <th>转化率</th>
                  <th>趋势</th>
                  <th>线索占比</th>
                </tr>
              </thead>
              <tbody>
                {CHANNELS.map((channel) => (
                  <tr key={channel.id}>
                    <td>
                      <span className="bw-cell-strong">{channel.name}</span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">
                        {formatNumber(channel.leads)}
                      </span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{channel.deals}</span>
                    </td>
                    <td>
                      <span className="bw-cell-strong">{channel.rate}%</span>
                    </td>
                    <td>
                      <Pill tone={channel.trend >= 0 ? 'green' : 'red'}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                          }}
                        >
                          {channel.trend >= 0 ? (
                            <ArrowUpRight size={10} />
                          ) : (
                            <ArrowDownRight size={10} />
                          )}
                          {Math.abs(channel.trend)}%
                        </span>
                      </Pill>
                    </td>
                    <td style={{ minWidth: 130 }}>
                      <div className="bw-cell-main" style={{ gap: 8 }}>
                        <ProgressBar
                          value={(channel.leads / maxLeads) * 100}
                          tone="blue"
                          label={`${channel.name} 线索占比`}
                        />
                        <span className="bw-cell-muted">
                          {Math.round((channel.leads / totalLeads) * 100)}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>

        <div className="bw-stack">
          <Card>
            <CardHead title="线索趋势" subtitle="近 6 个月" />
            <div className="bw-trend">
              {monthly.map((item) => (
                <div className="bw-trend-col" key={item.month}>
                  <span className="bw-trend-value">{item.leads}</span>
                  <div
                    className="bw-trend-bar"
                    style={{ height: `${(item.leads / maxMonthly) * 100}%` }}
                  />
                  <span>{item.month}</span>
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <CardHead title="渠道建议" subtitle="基于本月转化" />
            <div className="bw-doc-list">
              <div className="bw-doc-item">
                <span className="bw-doc-icon">
                  <ArrowUpRight size={13} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>企业微信复购</strong>
                  <span>转化率最高，建议增加老客户转介绍激励。</span>
                </div>
                <Pill tone="green">加投</Pill>
              </div>
              <div className="bw-doc-item">
                <span className="bw-doc-icon">
                  <ArrowDownRight size={13} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>展会线索</strong>
                  <span>趋势下滑，需缩短首触达跟进时长。</span>
                </div>
                <Pill tone="amber">优化</Pill>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
