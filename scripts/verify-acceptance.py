#!/usr/bin/env python3
"""验收后独立对账：直接查 Odoo 库，不采信 AI 口述。"""
import xmlrpc.client, json

env = {}
for line in open('/opt/waimao-odoo/.env', encoding='utf-8'):
    line = line.strip()
    if not line or line.startswith('#') or '=' not in line:
        continue
    k, v = line.split('=', 1)
    env[k.strip()] = v.strip()
URL, DB, USER = 'http://127.0.0.1:8069', 'erp_waimao', 'waimao_api'
PWD = env.get('ODOO_MASTER_PASSWORD') or env.get('ODOO_PASSWORD')
uid = xmlrpc.client.ServerProxy(f'{URL}/xmlrpc/2/common').authenticate(DB, USER, PWD, {})
M = xmlrpc.client.ServerProxy(f'{URL}/xmlrpc/2/object', allow_none=True)


def rd(m, d, f, limit=5000, order='id'):
    return M.execute_kw(DB, uid, PWD, m, 'search_read', [d],
                        {'fields': f, 'limit': limit, 'order': order})


print('═' * 62)
print('① 销售订单')
print('═' * 62)
sos = rd('sale.order', [], ['id', 'name', 'state', 'delivery_status', 'invoice_status',
                            'amount_untaxed', 'amount_tax', 'amount_total',
                            'currency_id', 'partner_id', 'date_order', 'order_line'])
for s in sos:
    print(f"  {s['name']:<9} {s['state']:<6} 发货={str(s['delivery_status']):<8} "
          f"开票={s['invoice_status']:<12} 未税={s['amount_untaxed']:<10} "
          f"税={s['amount_tax']:<5} 币={s['currency_id'][1] if s['currency_id'] else '-'}")

print('\n  ── 订单行明细 ──')
lines = rd('sale.order.line', [], ['order_id', 'product_id', 'product_uom_qty',
                                   'qty_delivered', 'qty_invoiced', 'price_unit',
                                   'price_subtotal', 'price_tax'], 200)
tot = 0
for l in lines:
    tot += l['price_subtotal']
    print(f"    {l['order_id'][1]:<9} {l['product_id'][1][:44]:<46} "
          f"订={l['product_uom_qty']:<7} 发={l['qty_delivered']:<7} "
          f"开票={l['qty_invoiced']:<6} 小计={l['price_subtotal']:<10} 税={l['price_tax']}")
print(f"    行小计合计 = {round(tot, 2)}")

print('\n' + '═' * 62)
print('② 采购单')
print('═' * 62)
pos = rd('purchase.order', [], ['id', 'name', 'state', 'amount_untaxed', 'amount_tax',
                                'currency_id', 'partner_id', 'picking_ids'])
po_tot = 0
for p in pos:
    po_tot += p['amount_untaxed']
    print(f"  {p['name']:<9} {p['state']:<9} 未税={p['amount_untaxed']:<10} "
          f"币={p['currency_id'][1] if p['currency_id'] else '-'}  "
          f"供应商={p['partner_id'][1] if p['partner_id'] else '-'}")
print(f"  采购合计未税 = {round(po_tot, 2)}")

print('\n  ── 采购行收货数量 ──')
pol = rd('purchase.order.line', [], ['order_id', 'product_id', 'product_qty', 'qty_received', 'price_subtotal'], 200)
for l in pol:
    print(f"    {l['order_id'][1]:<9} {l['product_id'][1][:42]:<44} "
          f"订={l['product_qty']:<8} 收={l['qty_received']:<8} 小计={l['price_subtotal']}")

print('\n' + '═' * 62)
print('③ 出入库单')
print('═' * 62)
picks = rd('stock.picking', [], ['id', 'name', 'state', 'origin', 'picking_type_id',
                                 'date_done', 'sale_id', 'move_ids'], 200)
for p in picks:
    print(f"  {p['name']:<16} {p['state']:<6} 来源={str(p['origin'] or '-'):<12} "
          f"类型={p['picking_type_id'][1][:26] if p['picking_type_id'] else '-'}")

print('\n' + '═' * 62)
print('④ 生产工单')
print('═' * 62)
mos = rd('mrp.production', [], ['id', 'name', 'state', 'product_id', 'product_qty',
                                'qty_produced', 'origin', 'date_finished'], 200)
for mo in mos:
    print(f"  {mo['name']:<16} {mo['state']:<10} {mo['product_id'][1][:40]:<42} "
          f"计划={mo['product_qty']:<7} 已产={mo['qty_produced']:<7} 完工={mo['date_finished'] or '-'}")

print('\n' + '═' * 62)
print('⑤ 期末库存（内部库位全部 quant，含 0 与负数）')
print('═' * 62)
quants = rd('stock.quant', [['location_id.usage', '=', 'internal']],
            ['product_id', 'location_id', 'quantity', 'reserved_quantity'], 2000, 'product_id')
for q in quants:
    flag = '  ⚠ 非零' if abs(q['quantity']) > 0.001 else ''
    print(f"  {q['product_id'][1][:56]:<58} {q['quantity']:<10}{flag}")

print('\n' + '═' * 62)
print('⑥ 发票 / 收付款')
print('═' * 62)
mvs = rd('account.move', [['move_type', 'in', ['out_invoice', 'in_invoice']]],
         ['name', 'move_type', 'state', 'amount_total', 'amount_residual', 'invoice_origin'])
if not mvs:
    print('  （无发票）')
for m in mvs:
    print(f"  {m['name']:<18} {m['move_type']:<13} {m['state']:<8} "
          f"总额={m['amount_total']:<10} 余额={m['amount_residual']:<10} 来源={m['invoice_origin'] or '-'}")
pays = rd('account.payment', [], ['name', 'payment_type', 'amount', 'state', 'reconciled_invoice_ids'])
if not pays:
    print('  （无收付款）')
for p in pays:
    print(f"  {p['name']:<20} {p['payment_type']:<9} {p['amount']:<10} {p['state']}")

print('\n' + '═' * 62)
print('⑦ 汇总判定')
print('═' * 62)
so = sos[0] if sos else None
print(f"  订单数          : {len(sos)}")
print(f"  订单金额(未税)  : {so['amount_untaxed'] if so else '-'}")
print(f"  订单币种        : {so['currency_id'][1] if so and so['currency_id'] else '-'}")
print(f"  税额            : {so['amount_tax'] if so else '-'}")
print(f"  发货状态        : {so['delivery_status'] if so else '-'}")
print(f"  采购单数        : {len(pos)}  合计未税 {round(po_tot, 2)}")
print(f"  入库单          : {len([p for p in picks if 'IN' in p['name']])} 张")
print(f"  出库单          : {len([p for p in picks if 'OUT' in p['name']])} 张")
print(f"  生产工单        : {len(mos)}  完工 {len([m for m in mos if m['state'] == 'done'])} 张")
print(f"  库存非零项      : {len([q for q in quants if abs(q['quantity']) > 0.001])}")
print(f"  发票            : {len(mvs)} 张")
