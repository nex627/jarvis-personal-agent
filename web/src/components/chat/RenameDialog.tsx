import { useState, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useChatStore } from '../../stores/chat';

interface RenameDialogProps {
  open: boolean;
  jid: string;
  currentName: string;
  onClose: () => void;
  /**
   * 传了就是「重命名子会话」，不传是「重命名工作区」。
   *
   * 两者走不同接口：
   *   - 工作区：`renameFlow(jid)` → `PATCH /api/groups/:jid`
   *   - 子会话：`renameConversation(jid, agentId)` → `PATCH /api/groups/:jid/sessions/:id`
   * 同一个弹窗覆盖两种，避免再写一个几乎一样的组件。
   */
  agentId?: string | null;
}

export function RenameDialog({
  open,
  jid,
  currentName,
  onClose,
  agentId = null,
}: RenameDialogProps) {
  const [name, setName] = useState(currentName);
  const [loading, setLoading] = useState(false);
  const renameFlow = useChatStore((s) => s.renameFlow);
  const renameConversation = useChatStore((s) => s.renameConversation);

  const isSession = !!agentId;

  useEffect(() => {
    if (open) setName(currentName);
  }, [open, currentName]);

  const handleConfirm = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;

    setLoading(true);
    try {
      if (isSession) await renameConversation(jid, agentId, trimmed);
      else await renameFlow(jid, trimmed);
      onClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{isSession ? '重命名对话' : '重命名工作区'}</DialogTitle>
        </DialogHeader>

        <div>
          <Label className="mb-2">{isSession ? '对话名称' : '工作区名称'}</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleConfirm(); }}
            placeholder="输入新名称"
            autoFocus
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button onClick={handleConfirm} disabled={loading || !name.trim()}>
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            确认
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
