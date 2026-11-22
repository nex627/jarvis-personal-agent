/**
 * 单证板块页内视图条（docs/143 定的范式：**页内视图条，不做垂直导航**）
 *
 * 原型的单证板块在左侧栏有 5 个入口（单证包 / 新建 / 模板与规则…）。
 * 我们不用侧边竖导航——全站没有，加一个就是两套交互。
 * 这里沿用采购/库存那套「一排等宽按钮 + aria-current 标当前」的写法。
 */
import { useNavigate } from 'react-router-dom';

const VIEWS = [
  { key: 'packages', label: '单证包', to: '/documents' },
  { key: 'templates', label: '模板与规则', to: '/documents/templates' },
] as const;

export type DocViewKey = (typeof VIEWS)[number]['key'];

export function DocViewTabs({ value }: { value: DocViewKey }) {
  const navigate = useNavigate();
  return (
    <div className="inline-flex self-start overflow-hidden rounded-lg border border-border">
      {VIEWS.map((v) => {
        const active = v.key === value;
        return (
          <button
            key={v.key}
            type="button"
            onClick={() => navigate(v.to)}
            aria-current={active ? 'page' : undefined}
            className={[
              'px-3 py-1.5 text-xs font-medium transition-colors',
              active
                ? 'bg-primary text-primary-foreground'
                : 'bg-background text-muted-foreground hover:text-foreground',
            ].join(' ')}
          >
            {v.label}
          </button>
        );
      })}
    </div>
  );
}

export default DocViewTabs;
