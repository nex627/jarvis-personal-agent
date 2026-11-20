/**
 * 多视图配方静态门禁（docs/103 §三）。纯离线：只做配置解析 + 静态自检，不连 Odoo、不改库。
 *
 *   node scripts/verify-multiview.mjs
 *
 * 覆盖：
 *   1. resolveSpec 按 view 选中正确 model spec；非法 view 回落默认；单视图配方忽略 view
 *   2. mergeSpec 聚合多视图 models/fields/write/stages
 *   3. 4 个新配方 selfCheck 全绿，crm/sale 零回归
 *   4. 只读视图（库存台账）无 write 段：任何 patch 都写不进去（validatePatch 全 drop）
 *   5. 阶段 reverse 逐视图对账：发票视图不含 paid、收付款视图不含 posted 也不误判
 *   6. buildFunnel 非阶段分组（产品按 category）产出非空分布
 */
import * as factory from '../base-server/factory.mjs';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

console.log('[A] resolveSpec / mergeSpec');
const stock = factory.loadConnector('stock');
check('stock 有 2 个视图', stock && stock.views && Object.keys(stock.views).length === 2);
check('resolveSpec(quant) → stock.quant', factory.resolveSpec(stock, 'quant').spec.model === 'stock.quant');
check('resolveSpec(picking) → stock.picking', factory.resolveSpec(stock, 'picking').spec.model === 'stock.picking');
check('非法 view 回落默认模型', factory.resolveSpec(stock, 'bogus').spec.model === 'stock.quant');
const sale = factory.loadConnector('sale');
check('单视图配方忽略 view 参数', factory.resolveSpec(sale, 'whatever').spec.model === 'sale.order');
const finMerge = factory.mergeSpec(factory.loadConnector('finance'));
check('mergeSpec 聚合 2 个 models 的字段', finMerge.fields.amount && finMerge.fields.payType);
check('mergeSpec 聚合 write', Boolean(finMerge.write.date && finMerge.write.stage));

console.log('\n[B] 全部配方静态自检');
const results = factory.selfCheck();
for (const id of ['crm', 'sale', 'product', 'purchase', 'stock', 'finance']) {
  const r = results.find((x) => x.id === id);
  const clean = r && r.r1 === 'PASS' && r.connector && r.manifest && r.r2 === 'PASS' && r.policy === 'PASS' && r.iso === 'PASS';
  check(`${id} 自检全绿`, clean, JSON.stringify(r));
}

console.log('\n[C] 只读视图写保护');
const quantSpec = factory.resolveSpec(stock, 'quant').spec;
const quantRecipe = factory.listRecipes().stock;
const patched = factory.validatePatch(quantRecipe, quantSpec, { qty: 999, reserved: 1 });
check('库存台账无 write 映射 → patch 全被 drop', Object.keys(patched.accepted).length === 0 && patched.dropped.length === 2, JSON.stringify(patched));

console.log('\n[D] 逐视图阶段 reverse');
const finR2 = factory.checkR2('finance');
check('财务多视图阶段对账通过', finR2.ok, JSON.stringify(finR2.issues));
const stockR2 = factory.checkR2('stock');
check('库存多视图阶段对账通过', stockR2.ok, JSON.stringify(stockR2.issues));

console.log('\n[E] 非阶段漏斗');
const prodRecipe = factory.listRecipes().product;
const fakeItems = [
  { category: '食品', price: 100 }, { category: '食品', price: 200 }, { category: '饮料', price: 50 },
];
const funnel = factory.buildFunnel(prodRecipe, fakeItems);
check('产品分类漏斗非空且按金额降序', Array.isArray(funnel) && funnel.length === 2 && funnel[0].key === '食品' && funnel[0].amount === 300, JSON.stringify(funnel));

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
if (fail) process.exitCode = 1;
