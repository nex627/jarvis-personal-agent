import { MoreHorizontal, Plus, PanelLeft, Pencil, Pin, RotateCcw, Trash2 } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useSessionPanelStore } from '../../stores/session-panel';
import type { GroupInfo } from '../../types';
import { ChatLayoutToggle } from './ChatLayoutToggle';

export function NeoWorkspaceHeader({ groups, activeJid, onSelect, onCreate, onRename, onClear, onDelete, onPin }: {
  groups: Record<string, GroupInfo>; activeJid: string | null;
  onSelect: (jid: string, folder: string) => void; onCreate: () => void;
  onRename: (jid: string, name: string) => void; onClear: (jid: string, name: string) => void;
  onDelete: (jid: string, name: string) => void; onPin: (jid: string) => void;
}) {
  const toggle = useSessionPanelStore((s) => s.toggle);
  const open = useSessionPanelStore((s) => s.open);
  const selected = activeJid ? groups[activeJid] : undefined;
  const entries = Object.entries(groups).sort(([,a],[,b]) => Number(!!b.is_my_home) - Number(!!a.is_my_home) || Number(!!b.pinned_at) - Number(!!a.pinned_at) || a.name.localeCompare(b.name));
  return <header className="nb-workspace-header">
    <div><h1>工作台</h1><p>与数字员工一起，把业务向前推进。</p></div>
    <div className="nb-workspace-actions">
      {/* 版本切换常驻顶栏：经典版这一侧只放目标按钮，把位置让给工作区选择器。 */}
      <ChatLayoutToggle variant="compact" />
      <label htmlFor="neo-workspace-picker">工作区</label>
      <select id="neo-workspace-picker" value={activeJid || ''} onChange={(e) => { const g = groups[e.target.value]; if (g) onSelect(e.target.value, g.folder); }}>
        <option value="" disabled>选择工作区</option>
        {entries.map(([jid,g]) => <option value={jid} key={jid}>{g.agent_profile_name ? `${g.agent_profile_name} · ` : ''}{g.name}</option>)}
      </select>
      <button className="nb-button" onClick={onCreate}><Plus size={15} />新建工作区</button>
      {selected && activeJid && <>
        <button className="nb-button nb-session-toggle" onClick={toggle} aria-label={open ? '收起会话列表' : '展开会话列表'} aria-pressed={open}><PanelLeft size={16} /></button>
        <DropdownMenu><DropdownMenuTrigger asChild><button className="nb-button" aria-label="管理当前工作区"><MoreHorizontal size={16} /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onPin(activeJid)}><Pin />{selected.pinned_at ? '取消置顶' : '置顶工作区'}</DropdownMenuItem>
            {selected.can_modify && <>
              <DropdownMenuItem onSelect={() => onRename(activeJid,selected.name)}><Pencil />重命名工作区</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onClear(activeJid,selected.name)}><RotateCcw />重建工作区</DropdownMenuItem>
              {!selected.is_home && <DropdownMenuItem className="text-destructive" onSelect={() => onDelete(activeJid,selected.name)}><Trash2 />删除工作区</DropdownMenuItem>}
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </>}
    </div>
  </header>;
}
