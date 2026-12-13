import { useState } from 'react';
import { ClipboardCheck, Clock, Sparkles, Users } from 'lucide-react';
import { toast } from 'sonner';

import { hrSeed, type HrRow } from './module-data';
import { Card, FilterBar, FormCard, KpiGrid, ModulePageShell, RowAction, Table, Tag } from './ModuleUI';

const NEXT_RATING: Record<string, string> = { A: 'A-', 'A-': 'B+', 'B+': 'B', B: 'A' };

export default function HrPage() {
  const [rows, setRows] = useState<HrRow[]>(hrSeed);
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState(false);

  const q = filter.trim().toLowerCase();
  const visible = q ? rows.filter((r) => [r.id, r.name, r.role, r.dept].some((v) => v.toLowerCase().includes(q))) : rows;

  return (
    <ModulePageShell title="人事" actions={<FilterBar value={filter} onChange={setFilter} addLabel="新增员工" onAdd={() => setForm(true)} />}>
      <KpiGrid items={[
        { label: '在职员工', value: String(rows.length), meta: '本月入职 3 人', icon: <Users className="h-3.5 w-3.5" />, tone: 'blue' },
        { label: '本月考勤异常', value: '4', meta: '1 人需复核', icon: <Clock className="h-3.5 w-3.5" />, tone: 'amber' },
        { label: '待考核', value: '6', meta: '季度考核', icon: <ClipboardCheck className="h-3.5 w-3.5" />, tone: 'green' },
        { label: '政策问答', value: '128', meta: '累计', icon: <Sparkles className="h-3.5 w-3.5" />, tone: 'purple' },
      ]} />

      {form && (
        <FormCard
          title="新增员工"
          fields={[
            { key: 'name', label: '姓名' },
            { key: 'role', label: '岗位' },
            { key: 'dept', label: '部门' },
            { key: 'rating', label: '考核', type: 'select', options: ['A', 'A-', 'B+', 'B'] },
          ]}
          onCancel={() => setForm(false)}
          onSave={(v) => {
            const n = 77 + rows.length - hrSeed.length + 1;
            setRows((prev) => [{
              id: `EMP-0${n}`,
              name: v.name || '—',
              role: v.role || '—',
              dept: v.dept || '—',
              days: '—',
              abn: '正常',
              rating: v.rating || 'A',
            }, ...prev]);
            setForm(false);
            toast.success('已保存');
          }}
        />
      )}

      <Card title="员工与考勤">
        <Table heads={['工号', '姓名', '岗位', '部门', '本月出勤', '异常', '考核', '操作']}>
          {visible.map((r) => (
            <tr key={r.id} className="hover:bg-[#FAF8F4]">
              <td className="whitespace-nowrap px-4 py-2.5 font-semibold text-navy-900">{r.id}</td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.name}</td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.role}</td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.dept}</td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.days}</td>
              <td className="whitespace-nowrap px-4 py-2.5">{r.abn}</td>
              <td className="px-4 py-2.5"><Tag text={r.rating} /></td>
              <td className="whitespace-nowrap px-4 py-2.5">
                <RowAction
                  label="考核"
                  onClick={() => {
                    const next = NEXT_RATING[r.rating] || 'A';
                    setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, rating: next } : x)));
                    toast.success(`${r.name} 考核已更新为 ${next}`);
                  }}
                />
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </ModulePageShell>
  );
}
