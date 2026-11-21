/**
 * Execution-detail drawer (docs/113). The only place where "rooms" become
 * visible as a list — deliberately behind a light trigger, off by default.
 */
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Loader2 } from 'lucide-react';
import type { RoomView } from '../../stores/rooms-v2';
import { RoomRow } from './RoomCard';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rooms: RoomView[];
  loading?: boolean;
}

export function RoomDrawer({ open, onOpenChange, rooms, loading }: Props) {
  const active = rooms.filter((r) => r.status === 'running' || r.status === 'idle').length;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[360px] max-w-[92vw]">
        <SheetHeader>
          <SheetTitle>执行详情</SheetTitle>
          <SheetDescription>
            {rooms.length
              ? `${rooms.length} 个子任务 · ${active} 个进行中`
              : '当前对话没有并行执行的子任务'}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-2 overflow-y-auto px-4 pb-4">
          {loading && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
            </div>
          )}
          {!loading && rooms.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              调度者在处理任务时会在这里显示进度。
            </p>
          )}
          {rooms.map((room) => (
            <RoomRow key={room.id} room={room} />
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
