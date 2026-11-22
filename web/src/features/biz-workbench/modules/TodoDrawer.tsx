import { toast } from 'sonner';
import {
  Check,
  CheckCircle2,
  Circle,
  ExternalLink,
  Inbox,
  MessageSquare,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { Todo } from '../types';
import { kindLabel, todoTone } from '../helpers';
import { Avatar, Drawer, Pill } from '../ui';

export function TodoDrawer({
  todo,
  ctx,
  onClose,
}: {
  todo: Todo;
  ctx: WorkbenchCtx;
  onClose: () => void;
}) {
  const done = todo.status === 'done';

  const markRead = () => {
    ctx.updateTodo(todo.id, { read: true });
    toast.success('已标记为已读', { description: '阅读状态与完成状态分开记录。' });
  };

  const complete = (label = '已完成') => {
    ctx.updateTodo(todo.id, {
      status: 'done',
      read: true,
      timeline: [
        ...todo.timeline,
        { at: '刚刚', text: `${ctx.view.name} ${label}。` },
      ],
    });
    toast.success(label, { description: todo.title });
  };

  const reject = () => {
    ctx.updateTodo(todo.id, {
      status: 'done',
      read: true,
      timeline: [
        ...todo.timeline,
        { at: '刚刚', text: `${ctx.view.name} 驳回该申请。` },
      ],
    });
    toast.success('已驳回', { description: '处理结果已写入审计记录。' });
  };

  return (
    <Drawer
      title={todo.title}
      subtitle={`${todo.source} · ${todo.refNo}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="bw-btn bw-btn-ghost bw-btn-md" onClick={onClose}>
            关闭
          </button>
          {todo.collabId ? (
            <button
              type="button"
              className="bw-btn bw-btn-secondary bw-btn-md"
              onClick={() => {
                onClose();
                ctx.openCollab(todo.collabId!);
              }}
            >
              <ExternalLink size={13} />
              查看询价详情
            </button>
          ) : null}
          {todo.kind === 'notice' ? (
            <>
              {!todo.read ? (
                <button
                  type="button"
                  className="bw-btn bw-btn-secondary bw-btn-md"
                  onClick={markRead}
                >
                  <Check size={13} />
                  标记已读
                </button>
              ) : null}
              {!done ? (
                <button
                  type="button"
                  className="bw-btn bw-btn-primary bw-btn-md"
                  onClick={() => complete('已归档')}
                >
                  <Inbox size={13} />
                  归档通知
                </button>
              ) : null}
            </>
          ) : todo.kind === 'approval' && !done ? (
            <>
              <button
                type="button"
                className="bw-btn bw-btn-danger bw-btn-md"
                onClick={reject}
              >
                驳回
              </button>
              <button
                type="button"
                className="bw-btn bw-btn-primary bw-btn-md"
                onClick={() => complete('已同意')}
              >
                <Check size={13} />
                同意
              </button>
            </>
          ) : !done ? (
            <button
              type="button"
              className="bw-btn bw-btn-primary bw-btn-md"
              onClick={() => complete()}
            >
              <CheckCircle2 size={13} />
              标记完成
            </button>
          ) : (
            <Pill tone="green" dot>
              已完成
            </Pill>
          )}
        </>
      }
    >
      <div className="bw-detail-meta" style={{ marginTop: 0, marginBottom: 14 }}>
        <Pill tone={todoTone(todo)}>{kindLabel(todo.kind)}</Pill>
        <Pill tone={todo.priority === 'high' ? 'red' : 'muted'}>
          {todo.priority === 'high'
            ? '高优先级'
            : todo.priority === 'low'
              ? '低优先级'
              : '普通'}
        </Pill>
        <Pill tone={todo.read ? 'muted' : 'blue'} dot={!todo.read}>
          {todo.read ? '已读' : '未读'}
        </Pill>
      </div>

      <div className="bw-info-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="bw-info-item">
          <span>负责人</span>
          <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Avatar name={todo.ownerName} size={20} />
            {todo.ownerName}
          </strong>
        </div>
        <div className="bw-info-item">
          <span>截止时间</span>
          <strong style={{ color: todo.priority === 'high' ? '#b3402a' : undefined }}>
            {todo.due}
          </strong>
        </div>
        <div className="bw-info-item">
          <span>关联客户</span>
          <strong>{todo.customer ?? '—'}</strong>
        </div>
        <div className="bw-info-item">
          <span>来源单据</span>
          <strong>{todo.refNo}</strong>
        </div>
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>事项说明</h2>
        </div>
        <p
          style={{
            margin: 0,
            color: 'var(--bw-muted)',
            fontSize: 11,
            lineHeight: 1.7,
          }}
        >
          {todo.summary}
        </p>
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>处理记录</h2>
          <span style={{ color: 'var(--bw-soft)', fontSize: 9 }}>
            阅读状态与完成状态分别记录
          </span>
        </div>
        <div className="bw-timeline">
          {[...todo.timeline].reverse().map((event) => (
            <div className="bw-timeline-item" key={`${event.at}-${event.text}`}>
              <span className={`bw-timeline-dot ${done ? 'bw-green' : ''}`} />
              <div className="bw-timeline-body">
                <strong>
                  {event.at}
                  <span>系统记录</span>
                </strong>
                <p>{event.text}</p>
              </div>
            </div>
          ))}
          <div className="bw-timeline-item">
            <span className="bw-timeline-dot bw-muted" />
            <div className="bw-timeline-body">
              <strong>
                {todo.createdAt}
                <span>创建</span>
              </strong>
              <p>
                {todo.kind === 'notice'
                  ? '系统通知已送达负责人，阅读后仍需归档。'
                  : '系统根据业务流转自动创建该事项。'}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="bw-section">
        <div className="bw-permission-note">
          <MessageSquare size={14} />
          {todo.kind === 'notice'
            ? '通知已读不等于处理完成。只有点击“归档通知”后，该事项才会进入已完成。'
            : '完成该事项会同步更新关联业务单据状态，并写入权限审计日志。'}
        </div>
      </div>

      <div className="bw-doc-list" style={{ marginTop: 14 }}>
        <div className="bw-doc-item">
          <span className="bw-doc-icon">
            {done ? <Circle size={13} /> : <CheckCircle2 size={13} />}
          </span>
          <div>
            <strong>{done ? '事项已闭环' : '等待处理'}</strong>
            <span>
              {done
                ? '处理结果已记录，可在“已完成”中查看'
                : `负责人：${todo.ownerName} · 截止 ${todo.due}`}
            </span>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
