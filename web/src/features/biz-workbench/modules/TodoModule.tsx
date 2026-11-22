import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Bell,
  CheckCheck,
  CheckCircle2,
  Inbox,
  Search,
  UsersRound,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { Todo } from '../types';
import { kindLabel, todoTone } from '../helpers';
import { Avatar, EmptyState, Pill, TableWrap } from '../ui';

export type TodoTab =
  | 'work'
  | 'approval'
  | 'notice'
  | 'initiated'
  | 'team'
  | 'done'
  | 'all';

export function TodoModule({
  ctx,
  tab,
  onTabChange,
}: {
  ctx: WorkbenchCtx;
  tab: TodoTab;
  onTabChange: (tab: TodoTab) => void;
}) {
  const { view } = ctx;
  const [keyword, setKeyword] = useState('');
  const [priority, setPriority] = useState('all');
  const [source, setSource] = useState('all');

  const scoped = ctx.todos;
  const own = scoped.filter((item) => item.ownerId === view.userId);

  const tabDefs: Array<{ key: TodoTab; label: string; count: number; hidden?: boolean }> = [
    {
      key: 'work',
      label: '我的工作',
      count: own.filter(
        (item) => item.kind === 'work' && item.status !== 'done',
      ).length,
    },
    {
      key: 'approval',
      label: '待我审批',
      count: (view.role === 'admin' ? scoped : own).filter(
        (item) => item.kind === 'approval' && item.status === 'pending',
      ).length,
    },
    {
      key: 'notice',
      label: '通知',
      count: own.filter(
        (item) => item.kind === 'notice' && item.status !== 'done',
      ).length,
    },
    {
      key: 'initiated',
      label: '我发起的',
      count: own.filter((item) => item.kind === 'initiated').length,
    },
    {
      key: 'team',
      label: '团队待办',
      count: (
        view.role === 'admin'
          ? scoped
          : scoped.filter((item) => item.teamId === view.teamId)
      ).filter((item) => item.status !== 'done').length,
      hidden: view.role !== 'admin' && view.role !== 'manager',
    },
    {
      key: 'done',
      label: '已完成',
      count: scoped.filter((item) => item.status === 'done').length,
    },
    {
      key: 'all',
      label: '全部',
      count: scoped.length,
    },
  ];

  const tabItems = useMemo(() => {
    let items: Todo[] = [];
    if (tab === 'work') {
      items = own.filter(
        (item) => item.kind === 'work' && item.status !== 'done',
      );
    } else if (tab === 'approval') {
      items = (view.role === 'admin' ? scoped : own).filter(
        (item) => item.kind === 'approval' && item.status === 'pending',
      );
    } else if (tab === 'notice') {
      items = own.filter(
        (item) => item.kind === 'notice' && item.status !== 'done',
      );
    } else if (tab === 'initiated') {
      items = own.filter((item) => item.kind === 'initiated');
    } else if (tab === 'team') {
      items = (
        view.role === 'admin'
          ? scoped
          : scoped.filter((item) => item.teamId === view.teamId)
      ).filter((item) => item.status !== 'done');
    } else if (tab === 'done') {
      items = scoped.filter((item) => item.status === 'done');
    } else {
      items = scoped;
    }

    if (keyword.trim()) {
      const q = keyword.trim().toLowerCase();
      items = items.filter((item) =>
        [item.title, item.summary, item.customer, item.refNo, item.ownerName]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q),
      );
    }
    if (priority !== 'all') {
      items = items.filter((item) => item.priority === priority);
    }
    if (source !== 'all') {
      items = items.filter((item) => item.source === source);
    }
    return [...items].sort((a, b) => {
      const weight = { high: 0, normal: 1, low: 2 };
      return weight[a.priority] - weight[b.priority];
    });
  }, [keyword, own, priority, scoped, source, tab, view.role, view.teamId]);

  const sourceOptions = useMemo(
    () => Array.from(new Set(scoped.map((item) => item.source))),
    [scoped],
  );

  const openTodo = (todo: Todo) => {
    ctx.updateTodo(todo.id, { read: true });
    ctx.openTodo(todo.id);
  };

  const complete = (todo: Todo, label = '已完成') => {
    ctx.updateTodo(todo.id, {
      status: 'done',
      read: true,
      timeline: [
        ...todo.timeline,
        { at: '刚刚', text: `${view.name} ${label}。` },
      ],
    });
    toast.success(label, { description: todo.title });
  };

  const markAllNoticesRead = () => {
    const unread = scoped.filter(
      (item) => item.kind === 'notice' && !item.read && item.ownerId === view.userId,
    );
    unread.forEach((item) => ctx.updateTodo(item.id, { read: true }));
    toast.success(
      unread.length ? `已标记 ${unread.length} 条通知为已读` : '没有未读通知',
      { description: '已读不等于完成，通知仍需归档。' },
    );
  };

  const summary = [
    {
      label: '待处理事项',
      value: scoped.filter(
        (item) => item.status !== 'done' && item.ownerId === view.userId,
      ).length,
      hint: '含工作、审批与通知',
    },
    {
      label: '今天到期',
      value: scoped.filter(
        (item) => item.status !== 'done' && item.due.includes('今天'),
      ).length,
      hint: '按截止时间排序',
    },
    {
      label: '待我审批',
      value: (view.role === 'admin' ? scoped : own).filter(
        (item) => item.kind === 'approval' && item.status === 'pending',
      ).length,
      hint: '审批结果写入审计',
    },
    {
      label: '未读通知',
      value: own.filter(
        (item) => item.kind === 'notice' && !item.read && item.status !== 'done',
      ).length,
      hint: '阅读后仍需归档',
    },
  ];

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">UNIFIED WORK ITEMS</span>
          <h1>待办中心</h1>
          <p>
            工作、审批、通知与我发起的询价统一收口；阅读状态与完成状态分开记录。
          </p>
        </div>
        <div className="bw-page-actions">
          {tab === 'notice' ? (
            <button
              type="button"
              className="bw-btn bw-btn-secondary bw-btn-md"
              onClick={markAllNoticesRead}
            >
              <CheckCheck size={14} />
              全部标为已读
            </button>
          ) : null}
          <button
            type="button"
            className="bw-btn bw-btn-primary bw-btn-md"
            onClick={() => ctx.openNewInquiry()}
          >
            发起询价
          </button>
        </div>
      </div>

      <div className="bw-scope-cards" style={{ marginBottom: 14 }}>
        {summary.map((item) => (
          <div className="bw-scope-card" key={item.label}>
            <span>{item.label}</span>
            <strong>{item.value}</strong>
            <small>{item.hint}</small>
          </div>
        ))}
      </div>

      <div className="bw-tabs">
        {tabDefs
          .filter((item) => !item.hidden)
          .map((item) => (
            <button
              key={item.key}
              type="button"
              className={`bw-tab ${tab === item.key ? 'bw-active' : ''}`}
              onClick={() => onTabChange(item.key)}
            >
              {item.key === 'team' ? <UsersRound size={12} style={{ marginRight: 5 }} /> : null}
              {item.label}
              <em>{item.count}</em>
            </button>
          ))}
      </div>

      <div className="bw-toolbar">
        <div className="bw-search">
          <Search size={14} />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索事项、客户或单据编号"
            aria-label="搜索待办"
          />
        </div>
        <select
          className="bw-select"
          value={priority}
          onChange={(event) => setPriority(event.target.value)}
          aria-label="按优先级筛选"
        >
          <option value="all">全部优先级</option>
          <option value="high">高优先级</option>
          <option value="normal">普通</option>
          <option value="low">低优先级</option>
        </select>
        <select
          className="bw-select"
          value={source}
          onChange={(event) => setSource(event.target.value)}
          aria-label="按来源筛选"
        >
          <option value="all">全部来源</option>
          {sourceOptions.map((item) => (
            <option value={item} key={item}>
              {item}
            </option>
          ))}
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="muted">
          {view.role === 'manager'
            ? '含本团队成员事项'
            : view.role === 'admin'
              ? '全公司事项'
              : '仅本人事项'}
        </Pill>
      </div>

      <div className="bw-card">
        {tabItems.length === 0 ? (
          <EmptyState
            icon={<Inbox size={20} />}
            title="当前没有符合条件的事项"
            text={
              tab === 'notice'
                ? '新的出库通知、报价更新会出现在这里。'
                : '可以切换其他分类，或调整筛选条件。'
            }
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>事项</th>
                  <th>来源</th>
                  <th>负责人</th>
                  <th>截止</th>
                  <th>优先级</th>
                  <th>状态</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {tabItems.map((todo) => (
                  <tr
                    key={todo.id}
                    className="bw-row-click"
                    onClick={() => openTodo(todo)}
                  >
                    <td>
                      <div className="bw-cell-main">
                        <span
                          className="bw-doc-icon"
                          style={{
                            background:
                              todo.kind === 'notice' ? '#e5edf5' : '#f4ead8',
                            color:
                              todo.kind === 'notice' ? '#2f5d86' : '#a1743a',
                          }}
                        >
                          {todo.kind === 'notice' ? (
                            <Bell size={13} />
                          ) : todo.kind === 'approval' ? (
                            <CheckCircle2 size={13} />
                          ) : (
                            <Inbox size={13} />
                          )}
                        </span>
                        <div>
                          <span className="bw-cell-title">
                            {!todo.read && todo.kind !== 'initiated' ? (
                              <i
                                style={{
                                  display: 'inline-block',
                                  width: 5,
                                  height: 5,
                                  marginRight: 6,
                                  borderRadius: '50%',
                                  background: 'var(--bw-red)',
                                  verticalAlign: 'middle',
                                }}
                              />
                            ) : null}
                            {todo.title}
                          </span>
                          <span className="bw-cell-sub">
                            {todo.refNo} · {todo.customer ?? '无关联客户'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{todo.source}</span>
                      <span className="bw-cell-sub">{kindLabel(todo.kind)}</span>
                    </td>
                    <td>
                      <div className="bw-cell-main">
                        <Avatar name={todo.ownerName} size={22} />
                        <span>{todo.ownerName}</span>
                      </div>
                    </td>
                    <td>
                      <span
                        className="bw-cell-muted"
                        style={{
                          color:
                            todo.due.includes('今天') && todo.status !== 'done'
                              ? 'var(--bw-red)'
                              : undefined,
                        }}
                      >
                        {todo.due}
                      </span>
                    </td>
                    <td>
                      <Pill
                        tone={
                          todo.priority === 'high'
                            ? 'red'
                            : todo.priority === 'low'
                              ? 'muted'
                              : 'amber'
                        }
                      >
                        {todo.priority === 'high'
                          ? '高'
                          : todo.priority === 'low'
                            ? '低'
                            : '普通'}
                      </Pill>
                    </td>
                    <td>
                      {todo.kind === 'notice' ? (
                        <Pill tone={todo.read ? 'muted' : 'blue'} dot={!todo.read}>
                          {todo.read ? '已读' : '未读'}
                        </Pill>
                      ) : (
                        <Pill tone={todoTone(todo)} dot>
                          {todo.status === 'done'
                            ? '已完成'
                            : todo.kind === 'approval'
                              ? '待审批'
                              : '待处理'}
                        </Pill>
                      )}
                    </td>
                    <td className="bw-cell-actions">
                      {todo.status === 'done' ? (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            openTodo(todo);
                          }}
                        >
                          查看
                        </button>
                      ) : todo.kind === 'notice' ? (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            if (!todo.read) ctx.updateTodo(todo.id, { read: true });
                            toast.success(todo.read ? '通知已读' : '已标记为已读');
                          }}
                        >
                          {todo.read ? '已读' : '标记已读'}
                        </button>
                      ) : todo.kind === 'approval' ? (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            openTodo(todo);
                          }}
                        >
                          去审批
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            complete(todo);
                          }}
                        >
                          完成
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </>
  );
}
