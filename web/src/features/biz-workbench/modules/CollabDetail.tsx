import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Clock,
  History,
  Lock,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  Truck,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { Collab, CollabItem, QuoteOption } from '../types';
import {
  collabTone,
  formatMoney,
  lineTotal,
  margin,
  quoteTotal,
} from '../helpers';
import {
  Button,
  Card,
  CardHead,
  EmptyState,
  Field,
  Modal,
  Pill,
  ProgressBar,
} from '../ui';
import { SUPPLIERS } from '../data';

export function CollabDetail({
  collab,
  ctx,
  onBack,
}: {
  collab: Collab;
  ctx: WorkbenchCtx;
  onBack: () => void;
}) {
  const { view } = ctx;
  const canSeeCost = view.canSeeCost;
  const canQuote = view.role === 'procurement' || view.role === 'admin';
  const canConfirm =
    view.role === 'sales' || view.role === 'manager' || view.role === 'admin';
  const selected = collab.options.find(
    (option) => option.id === collab.selectedOptionId,
  );
  const recommended =
    collab.options.find((option) => option.status === '推荐') ?? collab.options[0];
  const [editor, setEditor] = useState<{ option?: QuoteOption } | null>(null);
  const [adopt, setAdopt] = useState<QuoteOption | null>(null);
  const [changeRequest, setChangeRequest] = useState(false);
  const [changeReason, setChangeReason] = useState('');

  const relatedTodos = ctx.todos.filter((item) => item.collabId === collab.id);

  const sanitize = (text: string) =>
    canSeeCost
      ? text
      : text.replace(
          /成本[^。；，]*/g,
          '方案条件已更新',
        );

  const adoptOption = (option: QuoteOption) => {
    ctx.updateCollab(collab.id, (item) => ({
      ...item,
      status: '已采用',
      selectedOptionId: option.id,
      timeline: [
        ...item.timeline,
        {
          at: '刚刚',
          actor: view.name,
          text: `采用方案 ${option.code}，销售报价草稿已生成，等待发送客户。`,
          tone: 'green',
        },
      ],
    }));
    const todo = ctx.todos.find(
      (item) => item.collabId === collab.id && item.kind === 'approval',
    );
    if (todo) {
      ctx.updateTodo(todo.id, {
        status: 'done',
        read: true,
        timeline: [
          ...todo.timeline,
          { at: '刚刚', text: `已采用方案 ${option.code}。` },
        ],
      });
    }
    ctx.todos
      .filter(
        (item) =>
          item.collabId === collab.id &&
          item.kind === 'notice' &&
          item.status !== 'done',
      )
      .forEach((item) =>
        ctx.updateTodo(item.id, {
          status: 'done',
          read: true,
          timeline: [
            ...item.timeline,
            { at: '刚刚', text: `已采用方案 ${option.code}，通知归档。` },
          ],
        }),
      );
    setAdopt(null);
    toast.success(`已采用方案 ${option.code}`, {
      description: '销售报价草稿已生成，采购成本仍保持隐藏。',
    });
  };

  const requestChange = () => {
    if (!changeReason.trim()) return;
    ctx.updateCollab(collab.id, (item) => ({
      ...item,
      status: '采购处理中',
      timeline: [
        ...item.timeline,
        {
          at: '刚刚',
          actor: view.name,
          text: `要求调整报价：${changeReason.trim()}`,
          tone: 'amber',
        },
      ],
    }));
    const note = changeReason.trim();
    ctx.addTodo({
      id: `td-change-${collab.id}-${Date.now()}`,
      kind: 'work',
      title: `调整报价 · ${collab.customer}`,
      summary: `${view.name} 要求调整报价：${note}`,
      source: '询价协作',
      refNo: collab.no,
      customer: collab.customer,
      ownerId: collab.assigneeId,
      ownerName: collab.assigneeName,
      teamId: 't3',
      priority: 'high',
      due: collab.due,
      status: 'open',
      read: false,
      collabId: collab.id,
      createdAt: '刚刚',
      timeline: [
        { at: '刚刚', text: `销售提出改价要求：${note}` },
      ],
    });
    ctx.todos
      .filter(
        (item) =>
          item.collabId === collab.id &&
          item.ownerId === view.userId &&
          item.kind === 'notice' &&
          item.status !== 'done',
      )
      .forEach((item) =>
        ctx.updateTodo(item.id, {
          status: 'done',
          read: true,
          timeline: [
            ...item.timeline,
            { at: '刚刚', text: '销售要求调整报价，原通知归档。' },
          ],
        }),
      );
    setChangeRequest(false);
    setChangeReason('');
    toast.success('已通知采购调整报价', {
      description: '采购会收到待办，调整后以新版本重新提交。',
    });
  };

  return (
    <>
      <div className="bw-detail-head">
        <div className="bw-detail-title">
          <button type="button" className="bw-link-btn" onClick={onBack}>
            <ArrowLeft size={11} /> 返回询价列表
          </button>
          <span className="bw-page-eyebrow" style={{ marginTop: 9 }}>
            QUOTE COLLABORATION
          </span>
          <h1>{collab.customer}</h1>
          <p>
            {collab.no} · {collab.items.length} 项明细 · 发起人{' '}
            {collab.requesterName} · 采购 {collab.assigneeName}
          </p>
          <div className="bw-detail-meta">
            <Pill tone={collabTone(collab.status)} dot>
              {collab.status}
            </Pill>
            <Pill tone={collab.priority === 'high' ? 'red' : 'muted'}>
              {collab.priority === 'high' ? '高优先级' : '普通'}
            </Pill>
            <span style={{ color: 'var(--bw-soft)', fontSize: 10 }}>
              <Clock size={11} style={{ verticalAlign: '-2px', marginRight: 3 }} />
              期望报价截止 {collab.due}
            </span>
            <span style={{ color: 'var(--bw-soft)', fontSize: 10 }}>
              当前版本 {collab.options[0]?.version ?? '待报价'}
            </span>
          </div>
        </div>
        <div className="bw-detail-actions">
          {canQuote ? (
            <Button
              variant="secondary"
              icon={<Plus size={13} />}
              onClick={() => setEditor({})}
            >
              新增方案
            </Button>
          ) : null}
          {canConfirm && collab.options.length > 0 && collab.status !== '已采用' ? (
            <Button
              variant="primary"
              icon={<CheckCircle2 size={13} />}
              onClick={() => setAdopt(recommended)}
            >
              采用推荐方案
            </Button>
          ) : null}
          {canQuote ? (
            <Button
              variant={collab.options.length ? 'primary' : 'subtle'}
              icon={<Send size={13} />}
              onClick={() =>
                setEditor({ option: collab.options[0] ?? undefined })
              }
            >
              {collab.options.length ? '调整采购报价' : '提交采购报价'}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="bw-info-grid" style={{ marginBottom: 14 }}>
        <div className="bw-info-item">
          <span>客户</span>
          <strong>{collab.customer}</strong>
        </div>
        <div className="bw-info-item">
          <span>销售发起人</span>
          <strong>{collab.requesterName}</strong>
        </div>
        <div className="bw-info-item">
          <span>采购负责人</span>
          <strong>{collab.assigneeName}</strong>
        </div>
        <div className="bw-info-item">
          <span>协作版本</span>
          <strong>{collab.versions[0]?.version ?? '尚未报价'}</strong>
        </div>
      </div>

      <div className="bw-detail-grid">
        <div className="bw-stack">
          <Card padded={false}>
            <div className="bw-card-pad" style={{ paddingBottom: 2 }}>
              <CardHead
                title="询价明细"
                subtitle={`${collab.items.length} 项 · 客户目标价仅用于采购比价参考`}
                action={<Pill tone="muted">{collab.createdAt}</Pill>}
              />
            </div>
            <div className="bw-table-wrap">
              <table className="bw-table">
                <thead>
                  <tr>
                    <th>产品</th>
                    <th>规格</th>
                    <th>数量</th>
                    {view.role !== 'docs' ? <th>目标价</th> : null}
                    <th>备注</th>
                  </tr>
                </thead>
                <tbody>
                  {collab.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <span className="bw-cell-title">{item.name}</span>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{item.spec}</span>
                      </td>
                      <td>
                        <span className="bw-cell-strong">
                          {item.qty} {item.unit}
                        </span>
                      </td>
                      {view.role !== 'docs' ? (
                        <td>
                          <span className="bw-cell-muted">
                            {item.targetPrice
                              ? `¥${item.targetPrice} / ${item.unit}`
                              : '—'}
                          </span>
                        </td>
                      ) : null}
                      <td>
                        <span className="bw-cell-muted">
                          {item.note ?? '—'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHead
              title="采购方案"
              subtitle={
                canSeeCost
                  ? '成本层仅采购与业务管理员可见；销售只看到匿名方案与建议售价。'
                  : '供应商名称与采购成本已隐藏，只展示匿名方案与建议售价。'
              }
              action={
                collab.options.length ? (
                  <Pill tone="blue">{collab.options.length} 家供应商</Pill>
                ) : null
              }
            />
            {collab.options.length === 0 ? (
              <EmptyState
                icon={<ClipboardList size={20} />}
                title="采购正在比价"
                text={
                  canQuote
                    ? '回收供应商价格后提交方案，销售会收到报价待确认通知。'
                    : '采购正在整理供应商方案，提交后会通知你确认。'
                }
                action={
                  canQuote ? (
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Send size={12} />}
                      onClick={() => setEditor({})}
                    >
                      提交采购报价
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              collab.options.map((option) => {
                const cost = quoteTotal(option, 'cost');
                const sell = quoteTotal(option, 'sell');
                const optionMargin = margin(option);
                const isSelected = collab.selectedOptionId === option.id;
                return (
                  <div
                    className={`bw-quote-option ${isSelected ? 'bw-selected' : ''}`}
                    key={option.id}
                  >
                    <div className="bw-quote-head">
                      <span className="bw-quote-code">{option.code}</span>
                      <div className="bw-quote-title">
                        <strong>
                          {canSeeCost ? option.supplierName : `供应商 ${option.supplierCode}`}
                        </strong>
                        <span>
                          {canSeeCost
                            ? `${option.version} · 采购成本与建议售价`
                            : `${option.version} · 建议售价与交期`}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                        {isSelected ? (
                          <Pill tone="green" dot>
                            已采用
                          </Pill>
                        ) : null}
                        <Pill
                          tone={
                            option.status === '推荐'
                              ? 'green'
                              : option.status === '需复核'
                                ? 'amber'
                                : 'muted'
                          }
                        >
                          {option.status}
                        </Pill>
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-end',
                        justifyContent: 'space-between',
                        gap: 12,
                        marginTop: 11,
                      }}
                    >
                      <div>
                        <span
                          style={{
                            color: 'var(--bw-soft)',
                            fontSize: 9,
                          }}
                        >
                          {canSeeCost ? '采购成本' : '建议售价'}
                        </span>
                        <div className="bw-quote-price">
                          <strong>
                            {canSeeCost ? formatMoney(cost) : formatMoney(sell)}
                          </strong>
                          <span>
                            {canSeeCost
                              ? `建议售价 ${formatMoney(sell)} · 毛利 ${(optionMargin * 100).toFixed(1)}%`
                              : `含税到厂 · 按 ${option.leadTime} 交付`}
                          </span>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <span
                          style={{
                            color: 'var(--bw-soft)',
                            fontSize: 9,
                          }}
                        >
                          {canSeeCost ? `销售可售 ${formatMoney(sell)}` : '供应商'}
                        </span>
                        <div
                          style={{
                            color: 'var(--bw-ink)',
                            fontSize: 12,
                            fontWeight: 700,
                            marginTop: 4,
                          }}
                        >
                          {canSeeCost ? '成本已核算' : `匿名方案 ${option.code}`}
                        </div>
                      </div>
                    </div>

                    <div className="bw-quote-lines">
                      {option.lines.map((line) => (
                        <div className="bw-quote-line" key={line.itemId}>
                          <span>
                            {line.name} · {line.qty} 件
                          </span>
                          <strong>
                            {canSeeCost ? (
                              <>
                                <span style={{ color: 'var(--bw-soft)', fontWeight: 400 }}>
                                  成本 ¥{line.cost} / 件 ·{' '}
                                </span>
                                可售 ¥{line.sell} / 件
                              </>
                            ) : (
                              <>¥{line.sell} / 件 · {formatMoney(lineTotal(line, 'sell'))}</>
                            )}
                          </strong>
                        </div>
                      ))}
                    </div>

                    <div className="bw-quote-foot">
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <small style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <Truck size={11} /> 交期 {option.leadTime}
                        </small>
                        <small>MOQ {option.moq}</small>
                        <small>有效期至 {option.validUntil}</small>
                        {canSeeCost ? <small>{option.note}</small> : null}
                      </div>
                      <div className="bw-quote-actions">
                        {canQuote ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Pencil size={11} />}
                            onClick={() => setEditor({ option })}
                          >
                            调整成本
                          </Button>
                        ) : null}
                        {canConfirm && collab.status !== '已采用' ? (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => setAdopt(option)}
                          >
                            采用方案 {option.code}
                          </Button>
                        ) : null}
                        {!canQuote && !canConfirm ? (
                          <Pill tone="muted">只读</Pill>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {collab.status === '已采用' || collab.status === '已完成' ? (
              <div
                className="bw-form-note"
                style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 7 }}
              >
                <CheckCircle2 size={14} color="#3f7a58" />
                已采用方案 {selected?.code ?? '—'}，销售报价草稿已生成。后续改价会创建新版本并重新审批。
              </div>
            ) : null}
          </Card>

          <Card>
            <CardHead
              title="版本记录"
              subtitle="每次改价都会保留版本、操作人与原因"
              action={<History size={15} color="#a1743a" />}
            />
            {collab.versions.length === 0 ? (
              <EmptyState
                icon={<History size={19} />}
                title="尚无报价版本"
                text="采购首次提交后会生成 V1。"
              />
            ) : (
              <div className="bw-timeline">
                {collab.versions.map((version, index) => (
                  <div className="bw-timeline-item" key={version.version}>
                    <span
                      className={`bw-timeline-dot ${index === 0 ? 'bw-amber' : 'bw-muted'}`}
                    />
                    <div className="bw-timeline-body">
                      <strong>
                        {version.version}
                        <span>{version.at} · {version.by}</span>
                      </strong>
                      <p>
                        {canSeeCost
                          ? version.reason
                          : '采购更新报价版本，建议售价与交期同步调整。'}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="bw-stack">
          <Card>
            <CardHead
              title={canSeeCost ? '成本层数据' : '成本隔离状态'}
              subtitle={
                canSeeCost
                  ? '仅采购与业务管理员可见'
                  : '销售与销售主管硬隐藏，接口与前端双重过滤'
              }
              action={
                canSeeCost ? (
                  <Pill tone="green" dot>
                    可见
                  </Pill>
                ) : (
                  <Pill tone="muted" dot>
                    已隐藏
                  </Pill>
                )
              }
            />
            {canSeeCost ? (
              <>
                <div className="bw-kv">
                  <span>采购成本合计</span>
                  <strong>
                    {collab.options.length
                      ? formatMoney(quoteTotal(collab.options[0], 'cost'))
                      : '—'}
                  </strong>
                </div>
                <div className="bw-kv">
                  <span>建议售价合计</span>
                  <strong>
                    {collab.options.length
                      ? formatMoney(quoteTotal(collab.options[0], 'sell'))
                      : '—'}
                  </strong>
                </div>
                <div className="bw-kv">
                  <span>方案毛利</span>
                  <strong>
                    {collab.options.length
                      ? `${(margin(collab.options[0]) * 100).toFixed(1)}%`
                      : '—'}
                  </strong>
                </div>
                <div className="bw-kv">
                  <span>供应商</span>
                  <strong>
                    {collab.options.length
                      ? `${collab.options.length} 家已报价`
                      : '尚未回收'}
                  </strong>
                </div>
              </>
            ) : (
              <div className="bw-permission-note">
                <Lock size={15} />
                <div>
                  <strong style={{ display: 'block', color: 'var(--bw-navy)', marginBottom: 3 }}>
                    当前视角不可查看采购成本与供应商
                  </strong>
                  销售只能看到匿名方案 A/B/C、建议售价、交期和 MOQ；成本字段不会下发到当前页面。
                </div>
              </div>
            )}
          </Card>

          <Card>
            <CardHead
              title="协作进度"
              subtitle={`${collab.requesterName} 发起 · ${collab.assigneeName} 负责`}
            />
            <div className="bw-ship-timeline">
              {['已提交', '采购比价', '报价确认', '已采用'].map((step, index) => {
                const stepIndex =
                  collab.status === '待采购响应'
                    ? 0
                    : collab.status === '采购处理中'
                      ? 1
                      : collab.status === '报价待确认'
                        ? 2
                        : 3;
                return (
                  <div
                    className={`bw-ship-step ${
                      index < stepIndex
                        ? 'bw-done'
                        : index === stepIndex
                          ? 'bw-current'
                          : ''
                    }`}
                    key={step}
                  >
                    {step}
                  </div>
                );
              })}
            </div>
            <div className="bw-kv">
              <span>期望截止</span>
              <strong>{collab.due}</strong>
            </div>
            <div className="bw-kv">
              <span>当前状态</span>
              <strong>{collab.status}</strong>
            </div>
            <div className="bw-kv">
              <span>已采用方案</span>
              <strong>{selected ? `方案 ${selected.code}` : '尚未采用'}</strong>
            </div>
            {canConfirm && collab.options.length > 0 && collab.status !== '已采用' ? (
              <div style={{ display: 'flex', gap: 7, marginTop: 10 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<MessageSquare size={12} />}
                  onClick={() => setChangeRequest(true)}
                  className="bw-grow"
                >
                  要求修改
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<CheckCircle2 size={12} />}
                  onClick={() => setAdopt(recommended)}
                  className="bw-grow"
                >
                  采用推荐
                </Button>
              </div>
            ) : null}
          </Card>

          <Card>
            <CardHead
              title="协作时间线"
              subtitle="报价、改价与确认全过程留痕"
            />
            <div className="bw-timeline">
              {[...collab.timeline].reverse().map((event, index) => (
                <div className="bw-timeline-item" key={`${event.at}-${index}`}>
                  <span
                    className={`bw-timeline-dot ${
                      event.tone === 'green'
                        ? 'bw-green'
                        : event.tone === 'amber'
                          ? 'bw-amber'
                          : event.tone === 'red'
                            ? 'bw-red'
                            : event.tone === 'muted'
                              ? 'bw-muted'
                              : ''
                    }`}
                  />
                  <div className="bw-timeline-body">
                    <strong>
                      {event.actor}
                      <span>{event.at}</span>
                    </strong>
                    <p>{sanitize(event.text)}</p>
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {relatedTodos.length ? (
            <Card>
              <CardHead
                title="关联待办"
                subtitle="销售与采购各自收到对应事项"
                action={<ClipboardList size={15} color="#a1743a" />}
              />
              <div className="bw-mini-list">
                {relatedTodos.map((todo) => (
                  <button
                    type="button"
                    className="bw-mini-row"
                    key={todo.id}
                    onClick={() => ctx.openTodo(todo.id)}
                  >
                    <div className="bw-mini-main">
                      <span className="bw-mini-title">{todo.title}</span>
                      <span className="bw-mini-sub">
                        {todo.ownerName} · {todo.due}
                      </span>
                    </div>
                    <Pill tone={todo.status === 'done' ? 'muted' : 'amber'}>
                      {todo.status === 'done' ? '已完成' : '待处理'}
                    </Pill>
                  </button>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
      </div>

      {editor ? (
        <QuoteEditor
          collab={collab}
          option={editor.option}
          ctx={ctx}
          onClose={() => setEditor(null)}
        />
      ) : null}

      {adopt ? (
        <Modal
          title={`采用方案 ${adopt.code}`}
          subtitle="采用后会生成销售报价草稿，采购成本继续对销售隐藏。"
          onClose={() => setAdopt(null)}
          width={500}
          footer={
            <>
              <Button variant="ghost" onClick={() => setAdopt(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                icon={<CheckCircle2 size={13} />}
                onClick={() => adoptOption(adopt)}
              >
                确认采用
              </Button>
            </>
          }
        >
          <div className="bw-kv">
            <span>客户</span>
            <strong>{collab.customer}</strong>
          </div>
          <div className="bw-kv">
            <span>方案</span>
            <strong>
              {canSeeCost ? adopt.supplierName : `供应商 ${adopt.supplierCode}`}
            </strong>
          </div>
          <div className="bw-kv">
            <span>建议售价合计</span>
            <strong>{formatMoney(quoteTotal(adopt, 'sell'))}</strong>
          </div>
          <div className="bw-kv">
            <span>交期</span>
            <strong>{adopt.leadTime}</strong>
          </div>
          <div className="bw-kv">
            <span>有效期至</span>
            <strong>{adopt.validUntil}</strong>
          </div>
          <div className="bw-form-note" style={{ marginTop: 10 }}>
            采用后如果客户要求改价，将创建新版本并重新走销售确认；原版本保留可追溯。
          </div>
        </Modal>
      ) : null}

      {changeRequest ? (
        <Modal
          title="要求采购调整报价"
          subtitle={`${collab.no} · 采购 ${collab.assigneeName}`}
          onClose={() => setChangeRequest(false)}
          width={520}
          footer={
            <>
              <Button variant="ghost" onClick={() => setChangeRequest(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                icon={<Send size={13} />}
                onClick={requestChange}
                disabled={!changeReason.trim()}
              >
                提交修改要求
              </Button>
            </>
          }
        >
          <Field label="修改原因" hint="会同步给采购并写入版本记录">
            <textarea
              value={changeReason}
              onChange={(event) => setChangeReason(event.target.value)}
              placeholder="例如：客户希望交期缩短到 10 天，或者目标价再下调 3%。"
            />
          </Field>
          <div className="bw-form-note" style={{ marginTop: 10 }}>
            采购修改后会重新提交版本，销售会再次收到“报价待确认”通知。
          </div>
        </Modal>
      ) : null}

      {selected && collab.status === '已采用' ? (
        <div style={{ marginTop: 14 }}>
          <ProgressBar value={100} tone="green" label="报价流程已完成" />
        </div>
      ) : null}
    </>
  );
}

function nextVersion(current: string): string {
  const match = current.match(/V(\d+)/);
  return `V${match ? Number(match[1]) + 1 : 1}`;
}

function QuoteEditor({
  collab,
  option,
  ctx,
  onClose,
}: {
  collab: Collab;
  option?: QuoteOption;
  ctx: WorkbenchCtx;
  onClose: () => void;
}) {
  const code = useMemo(() => {
    const letters = ['A', 'B', 'C', 'D', 'E'];
    return letters[collab.options.length] ?? 'F';
  }, [collab.options.length]);

  const [supplierName, setSupplierName] = useState(
    option?.supplierName ?? SUPPLIERS[0].name,
  );
  const [leadTime, setLeadTime] = useState(option?.leadTime ?? '12 天');
  const [validUntil, setValidUntil] = useState(option?.validUntil ?? '11-30');
  const [reason, setReason] = useState(
    option ? '根据供应商反馈调整报价。' : '首次提交采购比价结果。',
  );
  const [costs, setCosts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      collab.items.map((item) => {
        const line = option?.lines.find((entry) => entry.itemId === item.id);
        return [
          item.id,
          String(
            line?.cost ??
              Math.round((item.targetPrice ?? 0) * 0.88 * 100) / 100,
          ),
        ];
      }),
    ),
  );
  const [sells, setSells] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      collab.items.map((item) => {
        const line = option?.lines.find((entry) => entry.itemId === item.id);
        return [
          item.id,
          String(line?.sell ?? item.targetPrice ?? 0),
        ];
      }),
    ),
  );

  const items: CollabItem[] = collab.items;
  const totalCost = items.reduce(
    (sum, item) => sum + Number(costs[item.id] || 0) * item.qty,
    0,
  );
  const totalSell = items.reduce(
    (sum, item) => sum + Number(sells[item.id] || 0) * item.qty,
    0,
  );
  const totalMargin = totalSell ? (totalSell - totalCost) / totalSell : 0;

  const notifyRequester = (label: string) => {
    ctx.addTodo({
      id: `td-quote-${collab.id}-${Date.now()}`,
      kind: 'notice',
      title: `报价待确认 · ${collab.customer}`,
      summary: `采购已提交${label}，请在 ${collab.due} 前确认价格与交期。`,
      source: '询价协作',
      refNo: collab.no,
      customer: collab.customer,
      ownerId: collab.requesterId,
      ownerName: collab.requesterName,
      teamId: collab.teamId,
      priority: 'high',
      due: collab.due,
      status: 'open',
      read: false,
      collabId: collab.id,
      createdAt: '刚刚',
      timeline: [{ at: '刚刚', text: `采购提交${label}，系统通知销售确认。` }],
    });
  };

  const closeAssigneeWork = () => {
    ctx.todos
      .filter(
        (item) =>
          item.collabId === collab.id &&
          item.kind === 'work' &&
          item.ownerId === collab.assigneeId &&
          item.status !== 'done',
      )
      .forEach((item) =>
        ctx.updateTodo(item.id, {
          status: 'done',
          read: true,
          timeline: [
            ...item.timeline,
            { at: '刚刚', text: '采购已完成比价并提交报价。' },
          ],
        }),
      );
  };

  const save = () => {
    if (!reason.trim()) return;
    const lines = items.map((item) => ({
      itemId: item.id,
      name: item.name,
      qty: item.qty,
      cost: Number(costs[item.id] || 0),
      sell: Number(sells[item.id] || 0),
    }));

    if (option) {
      ctx.updateCollab(collab.id, (item) => ({
        ...item,
        status: '报价待确认',
        options: item.options.map((entry) =>
          entry.id === option.id
            ? {
                ...entry,
                supplierName,
                leadTime,
                validUntil,
                version: nextVersion(entry.version),
                lines,
                status: option.status,
              }
            : entry,
        ),
        versions: [
          {
            version: nextVersion(option.version),
            at: '刚刚',
            by: ctx.view.name,
            reason: reason.trim(),
          },
          ...item.versions,
        ],
        timeline: [
          ...item.timeline,
          {
            at: '刚刚',
            actor: ctx.view.name,
            text: `更新报价至 ${nextVersion(option.version)}：${reason.trim()}`,
            tone: 'blue',
          },
        ],
      }));
      notifyRequester(
        `方案 ${option.code} 更新至 ${nextVersion(option.version)}`,
      );
      closeAssigneeWork();
      toast.success(`报价已更新至 ${nextVersion(option.version)}`, {
        description: '销售会收到报价待确认通知，成本仍保持隐藏。',
      });
    } else {
      const newOption: QuoteOption = {
        id: `o${Date.now()}`,
        code: code as QuoteOption['code'],
        supplierCode: code,
        supplierName,
        leadTime,
        moq: '50 件',
        validUntil,
        note: '含税含运，按询价明细交付。',
        version: 'V1',
        status: collab.options.length === 0 ? '推荐' : '备选',
        lines,
      };
      ctx.updateCollab(collab.id, (item) => ({
        ...item,
        status: '报价待确认',
        options: [...item.options, newOption],
        versions: [
          {
            version: 'V1',
            at: '刚刚',
            by: ctx.view.name,
            reason: reason.trim(),
          },
          ...item.versions,
        ],
        timeline: [
          ...item.timeline,
          {
            at: '刚刚',
            actor: ctx.view.name,
            text: `提交方案 ${newOption.code}，等待销售确认。`,
            tone: 'green',
          },
        ],
      }));
      notifyRequester(`方案 ${newOption.code}`);
      closeAssigneeWork();
      toast.success(`方案 ${newOption.code} 已提交`, {
        description: '销售会收到报价待确认通知。',
      });
    }
    onClose();
  };

  return (
    <Modal
      title={option ? `调整采购报价 · 方案 ${option.code}` : '提交采购报价'}
      subtitle={`${collab.no} · ${collab.customer}`}
      onClose={onClose}
      width={760}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            icon={<Send size={13} />}
            onClick={save}
            disabled={!reason.trim()}
          >
            {option ? '提交新版本' : '提交方案'}
          </Button>
        </>
      }
    >
      <div className="bw-form-grid">
        <Field label="供应商" hint="仅采购与管理员可见">
          <select
            value={supplierName}
            onChange={(event) => setSupplierName(event.target.value)}
          >
            {SUPPLIERS.map((supplier) => (
              <option value={supplier.name} key={supplier.id}>
                {supplier.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="交期">
          <input
            value={leadTime}
            onChange={(event) => setLeadTime(event.target.value)}
          />
        </Field>
        <Field label="报价有效期">
          <input
            value={validUntil}
            onChange={(event) => setValidUntil(event.target.value)}
          />
        </Field>
        <Field label="方案状态">
          <input
            value={option?.status ?? (collab.options.length === 0 ? '推荐' : '备选')}
            readOnly
          />
        </Field>
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>成本与建议售价</h2>
          <Pill tone="muted">销售不可见成本列</Pill>
        </div>
        <div className="bw-table-wrap">
          <table className="bw-table">
            <thead>
              <tr>
                <th>产品</th>
                <th>数量</th>
                <th>采购成本 / 件</th>
                <th>建议售价 / 件</th>
                <th>小计成本</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <span className="bw-cell-title">{item.name}</span>
                    <span className="bw-cell-sub">{item.spec}</span>
                  </td>
                  <td>
                    <span className="bw-cell-muted">
                      {item.qty} {item.unit}
                    </span>
                  </td>
                  <td>
                    <input
                      className="bw-inline-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={costs[item.id]}
                      onChange={(event) =>
                        setCosts((prev) => ({
                          ...prev,
                          [item.id]: event.target.value,
                        }))
                      }
                      aria-label={`${item.name} 采购成本`}
                    />
                  </td>
                  <td>
                    <input
                      className="bw-inline-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={sells[item.id]}
                      onChange={(event) =>
                        setSells((prev) => ({
                          ...prev,
                          [item.id]: event.target.value,
                        }))
                      }
                      aria-label={`${item.name} 建议售价`}
                    />
                  </td>
                  <td>
                    <span className="bw-cell-strong">
                      {formatMoney(Number(costs[item.id] || 0) * item.qty)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 9,
            marginTop: 11,
          }}
        >
          <div className="bw-info-item">
            <span>成本合计</span>
            <strong>{formatMoney(totalCost)}</strong>
          </div>
          <div className="bw-info-item">
            <span>建议售价合计</span>
            <strong>{formatMoney(totalSell)}</strong>
          </div>
          <div className="bw-info-item">
            <span>毛利率</span>
            <strong>{(totalMargin * 100).toFixed(1)}%</strong>
          </div>
        </div>
      </div>

      <div className="bw-section">
        <Field label="调整原因" hint="会写入版本记录并展示给销售（成本描述会被脱敏）">
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </div>

      <div className="bw-form-note">
        修改后会生成新版本，原版本保留；销售收到新版本待确认通知，不会看到供应商名称与成本数字。
      </div>
    </Modal>
  );
}
