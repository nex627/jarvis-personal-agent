/**
 * 单证中心（`/documents`）—— 2026-11-22 起改为**单证包列表**。
 *
 * 这个文件名保留是因为 `App.tsx` 按路由懒加载它；实际实现搬到了
 * `components/documents/DocPackagesPage.tsx`，与详情/新建/模板页放在一起。
 *
 * 旧版（订单手风琴 + 内嵌面板）已删除：它回答的是同一个问题（哪单缺哪份），
 * 但一次只能看一单、无法横向比较。展开面板的能力搬到了详情页的「单证清单」页签。
 */
export { DocPackagesPage as DocumentsCenterPage, DocPackagesPage as default } from '@/components/documents/DocPackagesPage';
