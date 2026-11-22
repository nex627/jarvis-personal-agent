import { useMemo, useState } from 'react';
import { ClipboardList, Plus, ScanSearch, Send } from 'lucide-react';
import type { Collab, CollabItem, Customer, ViewProfile } from '../types';
import { Field, Modal, Pill } from '../ui';

export function NewInquiryModal({
  customers,
  view,
  nextNo,
  initialCustomer,
  onClose,
  onCreate,
}: {
  customers: Customer[];
  view: ViewProfile;
  nextNo: string;
  initialCustomer?: string;
  onClose: () => void;
  onCreate: (collab: Collab) => void;
}) {
  const [customerName, setCustomerName] = useState(
    initialCustomer ?? customers[0]?.name ?? '',
  );
  const [assigneeId, setAssigneeId] = useState('u4');
  const [due, setDue] = useState('11-24 18:00');
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<CollabItem[]>([]);
  const [parsedOnce, setParsedOnce] = useState(false);

  const selectedCustomer = useMemo(
    () => customers.find((item) => item.name === customerName),
    [customerName, customers],
  );

  const parseItems = (raw: string): CollabItem[] => {
    const lines = raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.map((line, index) => {
      const segments = line
        .split(/[，,]/)
        .map((part) => part.trim())
        .filter(Boolean);
      const name = segments[0] ?? line;
      const spec = segments.slice(1).join(' · ') || '按客户要求';
      const qtyMatch = line.match(/(\d+(?:\.\d+)?)\s*(件|套|台|米|个|只|pcs)/i);
      const priceMatch = line.match(
        /(?:目标价|单价|价格)\s*[:：]?\s*[¥￥]?(\d+(?:\.\d+)?)/,
      );
      return {
        id: `new-i${index + 1}`,
        name,
        spec,
        qty: qtyMatch ? Number(qtyMatch[1]) : 1,
        unit: qtyMatch ? qtyMatch[2] : '件',
        targetPrice: priceMatch ? Number(priceMatch[1]) : undefined,
      };
    });
  };

  const parse = () => {
    setParsed(parseItems(text));
    setParsedOnce(true);
  };

  const submit = () => {
    const items = parsed.length ? parsed : parseItems(text);
    if (!items.length) {
      setParsed([]);
      setParsedOnce(true);
      return;
    }
    setParsed(items);
    setParsedOnce(true);
    if (!selectedCustomer) return;
    const assigneeName = assigneeId === 'u9' ? '许岚' : '陈涛';
    const collab: Collab = {
      id: `q${Date.now()}`,
      no: nextNo,
      customerId: selectedCustomer.id,
      customer: selectedCustomer.name,
      requesterId: view.userId,
      requesterName: view.name,
      assigneeId,
      assigneeName,
      teamId: view.teamId,
      status: '待采购响应',
      priority: 'normal',
      due,
      createdAt: '刚刚',
      items,
      options: [],
      versions: [],
      timeline: [
        {
          at: '刚刚',
          actor: view.name,
          text: `提交询价，共 ${items.length} 项明细，等待 ${assigneeName} 响应。`,
          tone: 'muted',
        },
      ],
    };
    onCreate(collab);
  };

  return (
    <Modal
      title="发起询价"
      subtitle="从对话或明细直接提交给采购；采购会收到待办，报价回来后销售会收到待确认通知。"
      onClose={onClose}
      width={720}
      footer={
        <>
          <button type="button" className="bw-btn bw-btn-ghost bw-btn-md" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="bw-btn bw-btn-secondary bw-btn-md"
            onClick={parse}
            disabled={!text.trim()}
          >
            <ScanSearch size={13} />
            识别明细
          </button>
          <button
            type="button"
            className="bw-btn bw-btn-primary bw-btn-md"
            onClick={submit}
            disabled={!selectedCustomer || !text.trim()}
          >
            <Send size={13} />
            提交询价
          </button>
        </>
      }
    >
      <div className="bw-form-grid">
        <Field label="客户">
          <select
            value={customerName}
            onChange={(event) => setCustomerName(event.target.value)}
          >
            {customers.map((customer) => (
              <option value={customer.name} key={customer.id}>
                {customer.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="采购负责人">
          <select
            value={assigneeId}
            onChange={(event) => setAssigneeId(event.target.value)}
          >
            <option value="u4">陈涛 · 采购部</option>
            <option value="u9">许岚 · 采购部</option>
          </select>
        </Field>
        <Field label="期望报价截止" hint="采购会在到期前收到提醒">
          <input value={due} onChange={(event) => setDue(event.target.value)} />
        </Field>
        <Field label="发起人">
          <input value={`${view.name} · ${view.title}`} readOnly />
        </Field>
        <Field
          label="询价明细"
          hint="每行一个产品，可带规格、数量与目标价"
          className="bw-span-2"
        >
          <textarea
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setParsedOnce(false);
            }}
            placeholder={
              '法兰盘 DN80，304 不锈钢，120 件，目标价 168\n不锈钢螺栓 M16×80，A2-70，800 套，目标价 3.2\n密封垫 DN80，PTFE，240 件，目标价 6.5'
            }
          />
        </Field>
      </div>

      <div className="bw-form-note" style={{ marginTop: 12 }}>
        支持从对话内容直接粘贴。系统会识别数量、单位和目标价；规格与备注会一起带给采购。
      </div>

      {parsedOnce ? (
        <div style={{ marginTop: 14 }}>
          <div className="bw-section-head">
            <h2>已识别明细</h2>
            <Pill tone={parsed.length ? 'green' : 'amber'}>
              {parsed.length ? `${parsed.length} 项` : '未识别到明细'}
            </Pill>
          </div>
          {parsed.length ? (
            <div className="bw-doc-list">
              {parsed.map((item) => (
                <div className="bw-doc-item" key={item.id}>
                  <span className="bw-doc-icon">
                    <ClipboardList size={13} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>{item.name}</strong>
                    <span>
                      {item.spec} · {item.qty} {item.unit}
                      {item.targetPrice ? ` · 目标价 ¥${item.targetPrice}` : ''}
                    </span>
                  </div>
                  <Pill tone="muted">待采购报价</Pill>
                </div>
              ))}
            </div>
          ) : (
            <div className="bw-form-note">
              请按“产品，规格，数量 单位，目标价”的格式逐行填写，或直接粘贴客户对话。
            </div>
          )}
        </div>
      ) : (
        <div
          className="bw-empty"
          style={{ padding: '26px 20px 16px', marginTop: 8 }}
        >
          <div className="bw-empty-icon">
            <Plus size={19} />
          </div>
          <strong>填写明细后点击“识别明细”</strong>
          <p>识别结果会先展示，确认无误后再提交给采购。</p>
        </div>
      )}
    </Modal>
  );
}
