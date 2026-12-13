// 资质台账（docs/227 §6）：只读记录「哪个企业持有什么资质、到什么时候」。
// 无新增、无续约、无行内操作；数据由外部维护后写入，状态由到期日计算。
import { useState } from 'react';
import { Clock, Users } from 'lucide-react';

import { partnerSeed } from './module-data';
import { Card, FilterBar, KpiGrid, ModulePageShell, Table, Tag } from './ModuleUI';

const DAY = 24 * 60 * 60 * 1000;

function expiryStatus(expiry: string): { text: string; warn: boolean } {
  const end = new Date(`${expiry}T23:59:59`).getTime();
  if (!Number.isFinite(end)) return { text: '待登记', warn: true };
  if (end < Date.now()) return { text: '已过期', warn: true };
  if (end - Date.now() <= 90 * DAY) return { text: '90 天内到期', warn: true };
  return { text: '在有效期', warn: false };
}

export default function PartnerPage() {
  const [filter, setFilter] = useState('');

  const q = filter.trim().toLowerCase();
  const visible = q
    ? partnerSeed.filter((r) => [r.id, r.name, r.qual].some((v) => v.toLowerCase().includes(q)))
    : partnerSeed;
  const expiring = partnerSeed.filter((r) => expiryStatus(r.expiry).warn).length;

  return (
    <ModulePageShell title="伙伴管理" actions={<FilterBar value={filter} onChange={setFilter} />}>
      <KpiGrid items={[
        { label: '在册企业', value: String(partnerSeed.length), meta: '持证主体', icon: <Users className="h-3.5 w-3.5" />, tone: 'blue' },
        { label: '即将到期', value: String(expiring), meta: '90 天内 / 已过期', icon: <Clock className="h-3.5 w-3.5" />, tone: 'amber' },
      ]} />

      <Card title="资质台账">
        <Table heads={['企业', '资质', '到期日']}>
          {visible.map((r) => {
            const st = expiryStatus(r.expiry);
            return (
              <tr key={r.id} className="hover:bg-[#FAF8F4]">
                <td className="whitespace-nowrap px-4 py-2.5 font-semibold text-navy-900">{r.name}</td>
                <td className="px-4 py-2.5">{r.qual}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <span className="mr-2">{r.expiry}</span>
                  <Tag text={st.text} warn={st.warn} />
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </ModulePageShell>
  );
}
