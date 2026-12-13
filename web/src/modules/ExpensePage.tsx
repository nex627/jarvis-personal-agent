import { useState } from 'react';
import { Clock, Receipt, Sparkles, Wallet } from 'lucide-react';
import { toast } from 'sonner';

import { expenseSeed, type ExpenseRow } from './module-data';
import { Card, FilterBar, FormCard, KpiGrid, ModulePageShell, RowAction, Table, Tag } from './ModuleUI';

export default function ExpensePage() {
  const [rows, setRows] = useState<ExpenseRow[]>(expenseSeed);
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState(false);

  const q = filter.trim().toLowerCase();
  const visible = q ? rows.filter((r) => [r.id, r.who, r.why, r.approve].some((v) => v.toLowerCase().includes(q))) : rows;
  const pending = rows.filter((r) => r.approve === '待审批').length;
  const noVoucher = rows.filter((r) => r.approve === '已通过' && r.voucher === '—').length;

  const update = (id: string, patch: Partial<ExpenseRow>, msg: string) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    toast.success(msg);
  };

  return (
    <ModulePageShell title="费用报销" actions={<FilterBar value={filter} onChange={setFilter} addLabel="新建报销单" onAdd={() => setForm(true)} />}>
      <KpiGrid items={[
        { label: '本月报销', value: '¥ 86,400', meta: '12 单', icon: <Receipt className="h-3.5 w-3.5" />, tone: 'blue' },
        { label: '待审批', value: String(pending), meta: '需处理', icon: <Clock className="h-3.5 w-3.5" />, tone: 'amber' },
        { label: '待生成凭证', value: String(noVoucher), meta: '已审批未入账', icon: <Wallet className="h-3.5 w-3.5" />, tone: 'green' },
        { label: '发票识别率', value: '96.2%', meta: '近 50 张', icon: <Sparkles className="h-3.5 w-3.5" />, tone: 'purple' },
      ]} />

      {form && (
        <FormCard
          title="新建报销单"
          fields={[
            { key: 'who', label: '申请人', defaultValue: '周敏' },
            { key: 'why', label: '事由' },
            { key: 'amount', label: '金额' },
            { key: 'check', label: '制度校验', type: 'select', options: ['通过', '超预算'] },
          ]}
          onCancel={() => setForm(false)}
          onSave={(v) => {
            const n = 1129 + rows.length - expenseSeed.length;
            setRows((prev) => [{
              id: `EXP-${n}`,
              who: v.who || '周敏',
              why: v.why || '—',
              amount: v.amount || '¥ 0',
              check: v.check === '超预算' ? '超预算' : '通过',
              approve: '待审批',
              voucher: '—',
            }, ...prev]);
            setForm(false);
            toast.success('已保存');
          }}
        />
      )}

      <Card title="报销台账">
        <Table heads={['单号', '申请人', '事由', '金额', '制度校验', '审批', '凭证', '操作']}>
          {visible.map((r) => (
            <tr key={r.id} className="hover:bg-[#FAF8F4]">
              <td className="whitespace-nowrap px-4 py-2.5 font-semibold text-navy-900">{r.id}</td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.who}</td>
              <td className="px-4 py-2.5">{r.why}</td>
              <td className="whitespace-nowrap px-4 py-2.5 font-semibold">{r.amount}</td>
              <td className="px-4 py-2.5"><Tag text={r.check} warn={r.check === '超预算'} /></td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.approve}</td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.voucher}</td>
              <td className="whitespace-nowrap px-4 py-2.5">
                <div className="flex gap-2">
                  {r.approve === '待审批' && <>
                    <RowAction label="通过" onClick={() => update(r.id, { approve: '已通过' }, `${r.id} 已通过审批`)} />
                    <RowAction label="驳回" warn onClick={() => update(r.id, { approve: '已驳回' }, `${r.id} 已驳回`)} />
                  </>}
                  {r.approve === '已通过' && r.voucher === '—' && (
                    <RowAction label="生成凭证" onClick={() => update(r.id, { voucher: `EXP-JV-${String(rows.length + 62)}` }, `${r.id} 凭证已生成`)} />
                  )}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </ModulePageShell>
  );
}
