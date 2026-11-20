/**
 * 智能ERP · 模块页（docs/92 §九′）。
 *
 * 为什么要有这一层：模块页原本直接走 `/app/f/:appKey`，那是"一个独立应用"的入口——
 * 换了命名空间、换了外壳标题，用户体感还是两个应用。这里把模块挂到 `/apps/erp/:appKey`
 * 之下，并把兄弟模块列表交给 GenericAppPage 渲染成左栏切换器，
 * **切模块只换 URL 末段，不离开 /apps/erp**。
 *
 * `key={appKey}` 不能省：GenericAppPage 的 viewKey / 选中行 / 分页都是内部 state，
 * 不重挂载的话从 crm 切到 sale 会带着 crm 的视图 key 去渲染 sale 的配方。
 */
import { useParams } from 'react-router-dom';

import GenericAppPage from '@/factory/GenericAppPage';
import { isErpOrigin, useFactoryApps } from '@/hooks/useFactoryApps';

export default function ErpModulePage() {
  const { appKey = 'crm' } = useParams();
  const { rows, origins } = useFactoryApps();

  // 只把"能用的兄弟模块"列进切换器：已上架 + 配方文件还在。
  // 未上架的模块到不了这里（数据接口也会拒），列出来只会点出一片错误页。
  const modules = rows
    .filter((r) => isErpOrigin(origins[r.app_key]) && r.status === 'published' && r.recipe_exists)
    .map((r) => ({ key: r.app_key, label: r.title }));

  return <GenericAppPage key={appKey} appKey={appKey} erpModules={modules} />;
}
