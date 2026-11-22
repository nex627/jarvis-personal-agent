/**
 * 增长总览入口（docs/140）
 *
 * 单页，不做二级分派：营销增长板块的另外三页（邮件/社媒/独立站）各有自己的路由。
 * 保留这层薄壳是为了与 FinancePage / OrderCenterPage 的懒加载写法一致。
 */
import { GrowthOverviewPage } from '@/components/growth/GrowthOverviewPage';

export default function GrowthPage() {
  return <GrowthOverviewPage />;
}
