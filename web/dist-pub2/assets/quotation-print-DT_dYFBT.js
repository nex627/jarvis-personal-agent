import{m as T,f as w}from"./index-xLs1VIUY.js";/**
 * @license lucide-react v0.400.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const C=T("ShoppingCart",[["circle",{cx:"8",cy:"21",r:"1",key:"jimo8o"}],["circle",{cx:"19",cy:"21",r:"1",key:"13723u"}],["path",{d:"M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12",key:"9zh506"}]]),g={name:"宁波澜川管业科技有限公司",nameEn:"NINGBO LANCHUAN PIPING TECHNOLOGY CO., LTD.",mark:"LC",address:"中国浙江省宁波市北仑区保税区兴业路 88 号 3 号楼（315800）",tel:"+86 574 8688 2100",email:"sales@lanchuan-piping.com",website:"www.lanchuan-piping.com",bank:{beneficiary:"NINGBO LANCHUAN PIPING TECHNOLOGY CO., LTD.",bankName:"BANK OF CHINA, NINGBO BRANCH",accountNo:"3901 0188 0000 5678",swift:"BKCHCNBJ950",bankAddress:"NO. 139 YAOFENG ROAD, NINGBO, ZHEJIANG, CHINA"}},I={indigo:{key:"indigo",label:"深靛蓝",brand:"#1f3b63",soft:"#eef3fa",line:"#c7d6ea"}},h=I.indigo;function O(t=h){return`
  @page { size: A4; margin: 12mm 12mm 13mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    margin: 0; color: #1a1a1a; font-size: 11.5px; line-height: 1.5;
    font-family: "Helvetica Neue", Helvetica, Arial, "Microsoft YaHei", "PingFang SC", sans-serif;
  }
  .sheet {
    --brand: ${t.brand};
    --brand-soft: ${t.soft};
    --brand-line: ${t.line};
    max-width: 186mm; margin: 0 auto;
  }
  .toolbar { position: fixed; top: 10px; right: 10px; display: flex; gap: 8px; z-index: 9; }
  .toolbar button {
    padding: 6px 14px; font-size: 12px; cursor: pointer; border-radius: 4px;
    border: 1px solid var(--brand); background: #fff; color: var(--brand);
  }
  @media print { .toolbar { display: none; } }

  /* ---------- 抬头 ---------- */
  .lh { display: flex; gap: 12px; align-items: flex-start; padding-bottom: 9px; border-bottom: 3px solid var(--brand); }
  .lh .mark {
    flex: 0 0 auto; width: 46px; height: 46px; border-radius: 9px; background: var(--brand);
    color: #fff; font-size: 18px; font-weight: 700; letter-spacing: 1px;
    display: flex; align-items: center; justify-content: center;
  }
  .lh .who { flex: 1 1 auto; }
  .lh .en { font-size: 16.5px; font-weight: 700; color: var(--brand); letter-spacing: .3px; line-height: 1.25; }
  .lh .cn { font-size: 12.5px; font-weight: 600; color: #1a1a1a; letter-spacing: 3px; margin-top: 1px; }
  .lh .meta { margin-top: 5px; font-size: 10px; color: #5b6472; line-height: 1.65; }

  /* ---------- 标题带 ---------- */
  .band {
    margin-top: 11px; background: var(--brand); color: #fff; padding: 7px 12px;
    display: flex; align-items: baseline; justify-content: space-between;
  }
  .band .t { font-size: 18px; font-weight: 700; letter-spacing: 5px; }
  .band .s { font-size: 10.5px; letter-spacing: 2px; opacity: .92; }

  /* ---------- 双方信息 ---------- */
  .parties { display: flex; gap: 10px; margin-top: 11px; align-items: stretch; }
  .parties .card {
    flex: 1 1 0; border: 1px solid #d8dee7; border-left: 3px solid var(--brand);
    border-radius: 3px; padding: 7px 10px;
  }
  .parties .card.meta { flex: 0 0 62mm; }
  .cap { font-size: 9px; font-weight: 700; letter-spacing: 1.6px; color: var(--brand); text-transform: uppercase; margin-bottom: 3px; }
  .card .nm { font-size: 12.5px; font-weight: 600; line-height: 1.35; }
  .card .ln { font-size: 10px; color: #5b6472; line-height: 1.6; }
  table.kv { width: 100%; border-collapse: collapse; }
  table.kv td { padding: 2.5px 0; font-size: 10px; border-bottom: 1px dashed #e3e8ef; }
  table.kv tr:last-child td { border-bottom: none; }
  table.kv td:first-child { color: #5b6472; }
  table.kv td:last-child { text-align: right; font-weight: 600; white-space: nowrap; }

  /* ---------- 明细表 ---------- */
  table.items { width: 100%; border-collapse: collapse; margin-top: 11px; }
  table.items thead th {
    background: var(--brand); color: #fff; font-size: 9.5px; font-weight: 600;
    letter-spacing: .4px; padding: 6px; text-align: left; border: none; line-height: 1.4;
  }
  table.items thead th .en { display: block; font-weight: 400; opacity: .88; }
  table.items tbody td { padding: 5px 6px; font-size: 10.5px; border-bottom: 1px solid #e3e8ef; vertical-align: top; }
  /* 斑马纹只作用于普通行：:not() 保证合计行/运费行的自有底色不被盖掉 */
  table.items tbody tr:nth-child(even):not(.total):not(.sumrow) td { background: #f7f9fc; }
  table.items .c { text-align: center; }
  table.items .r { text-align: right; font-variant-numeric: tabular-nums; }
  .spec { display: block; color: #5b6472; font-size: 9.5px; margin-top: 1px; }
  table.items tr.sumrow td { color: #5b6472; font-size: 10px; }
  table.items tr.total td {
    background: var(--brand-soft); border-top: 2px solid var(--brand); border-bottom: none;
    color: var(--brand); font-weight: 700; font-size: 12px; padding: 7px 6px;
  }

  /* ---------- 大写金额 ---------- */
  .say {
    margin-top: 8px; background: var(--brand-soft); border-left: 3px solid var(--brand);
    padding: 6px 10px; font-size: 10.5px;
  }
  .say b { color: var(--brand); letter-spacing: .4px; }

  /* ---------- 条款 / 收款信息 ---------- */
  .boxes { display: flex; gap: 10px; margin-top: 11px; align-items: flex-start; }
  .boxes .box { flex: 1 1 0; border: 1px solid #d8dee7; border-radius: 3px; padding: 7px 10px; }
  .boxes ol { margin: 0; padding-left: 15px; font-size: 10px; line-height: 1.65; }
  .boxes ol li { margin-bottom: 1px; }
  .boxes .rowline { font-size: 10px; line-height: 1.75; }
  .boxes .rowline b { display: inline-block; min-width: 88px; color: #5b6472; font-weight: 600; }

  /* ---------- 签字 / 页脚 ---------- */
  .sign { display: flex; gap: 26px; margin-top: 26px; }
  .sign .col { flex: 1 1 0; }
  .sign .line { border-top: 1px solid #1a1a1a; margin-top: 30px; padding-top: 4px; font-size: 10px; color: #5b6472; }
  .foot {
    margin-top: 14px; padding-top: 7px; border-top: 1px solid #d8dee7;
    text-align: center; font-size: 9px; color: #8b95a3; letter-spacing: .3px;
  }`}function A(){const t=g;return`<div class="lh">
    <div class="mark">${e(t.mark)}</div>
    <div class="who">
      <div class="en">${e(t.nameEn)}</div>
      <div class="cn">${e(t.name)}</div>
      <div class="meta">
        ${e(t.address)}<br/>
        TEL ${e(t.tel)} &nbsp;·&nbsp; E-MAIL ${e(t.email)}${` &nbsp;·&nbsp; WEB ${e(t.website)}`}
      </div>
    </div>
  </div>`}function k(){const t=g;return`<div class="foot">
    ${e(t.nameEn)} &nbsp;·&nbsp; ${e(t.email)}${` &nbsp;·&nbsp; ${e(t.website)}`}
  </div>`}const e=t=>String(t??"").replace(/[&<>"]/g,a=>a==="&"?"&amp;":a==="<"?"&lt;":a===">"?"&gt;":"&quot;"),x=t=>t.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});function m(t,a){for(const n of a){const i=t[n];if(i!=null&&String(i)!=="")return String(i)}return""}function v(t,a){const n=m(t,a).replace(/[^0-9.\-]/g,""),i=Number(n);return Number.isFinite(i)?i:0}const N=["","ONE","TWO","THREE","FOUR","FIVE","SIX","SEVEN","EIGHT","NINE","TEN","ELEVEN","TWELVE","THIRTEEN","FOURTEEN","FIFTEEN","SIXTEEN","SEVENTEEN","EIGHTEEN","NINETEEN"],S=["","","TWENTY","THIRTY","FORTY","FIFTY","SIXTY","SEVENTY","EIGHTY","NINETY"];function L(t){const a=Math.floor(Math.abs(t)),n=Math.round((Math.abs(t)-a)*100),i=d=>{const l=[];return d>=100&&(l.push(`${N[Math.floor(d/100)]} HUNDRED`),d%=100),d>=20&&(l.push(S[Math.floor(d/10)]),d%=10),d>0&&l.push(N[d]),l.join(" ")};let o=a;const s=[];o>=1e6&&(s.push(`${i(Math.floor(o/1e6))} MILLION`),o%=1e6),o>=1e3&&(s.push(`${i(Math.floor(o/1e3))} THOUSAND`),o%=1e3),o>0&&s.push(i(o));const r=s.length?s.join(" "):"ZERO";return n>0?`${r} AND CENTS ${i(n)} ONLY`:`${r} ONLY`}async function E(t){var o,s;const a=await w.get(`/api/business/quotations/${t}`),n=(s=(o=a.versions)==null?void 0:o[0])==null?void 0:s.snapshot;let i=null;try{i=n?JSON.parse(n):null}catch{i=null}return{quotation:a.quotation,snapshot:i}}function $(t){return(Array.isArray(t==null?void 0:t.items)?t==null?void 0:t.items:[]).map((n,i)=>{const o=v(n,["qty","quantity"]),s=v(n,["price","unit_price"]),r=m(n,["amount","total"]),d=r!==""?Number(r)||0:o*s;return{name:m(n,["name","desc","description"])||`Item ${i+1}`,spec:m(n,["spec"]),qty:o?String(o):m(n,["qty","quantity"]),unit:m(n,["unit"]),price:s,amount:d}})}function R(t,a,n,i=h){const o=$(a),s=t.currency||"USD",r=Number(t.total_amount)||0,d=String((a==null?void 0:a.remark)??""),l=new Date,u=`${l.getFullYear()}-${String(l.getMonth()+1).padStart(2,"0")}-${String(l.getDate()).padStart(2,"0")}`,c=o.length?o.map((b,y)=>`<tr>
            <td class="c">${y+1}</td>
            <td>${e(b.name)}${b.spec?`<span class="spec">${e(b.spec)}</span>`:""}</td>
            <td class="c">${e(b.qty)}</td>
            <td class="c">${e(b.unit)}</td>
            <td class="r">${x(b.price)}</td>
            <td class="r">${x(b.amount)}</td>
          </tr>`).join(""):`<tr><td class="c">1</td><td>${e(d||"如明细行未录入，请先在报价单中补充品名与数量")}</td><td></td><td></td><td></td><td class="r">${x(r)}</td></tr>`,f=[n.customerCountry?e(n.customerCountry):"",n.contactName?`ATTN ${e(n.contactName)}${n.contactTitle?` (${e(n.contactTitle)})`:""}`:"",n.contactEmail?`E-MAIL ${e(n.contactEmail)}`:"",n.contactPhone?`TEL ${e(n.contactPhone)}`:""].filter(Boolean).join("<br/>"),p=g.bank;return`<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8"/>
<title>Quotation ${e(t.quotation_no)}</title>
<style>${O(i)}</style>
</head>
<body>
  <div class="toolbar"><button onclick="window.print()">打印 / 另存为 PDF</button></div>
  <div class="sheet">
    ${A()}

    <div class="band">
      <div class="t">QUOTATION</div>
      <div class="s">报 价 单 / PROFORMA INVOICE</div>
    </div>

    <div class="parties">
      <div class="card">
        <div class="cap">Buyer 买方</div>
        <div class="nm">${e(n.customerName)}</div>
        ${f?`<div class="ln">${f}</div>`:""}
      </div>
      <div class="card meta">
        <div class="cap">Document 单据信息</div>
        <table class="kv">
          <tr><td>QUOTATION NO. 单号</td><td>${e(t.quotation_no)}</td></tr>
          <tr><td>DATE 日期</td><td>${u}</td></tr>
          <tr><td>VALIDITY 有效期至</td><td>${e(t.valid_until||"—")}</td></tr>
          <tr><td>CURRENCY 币制</td><td>${e(s)}</td></tr>
          <tr><td>VERSION 版本</td><td>V${e(t.current_version)}</td></tr>
          <tr><td>STATUS 状态</td><td>${e(t.status)}</td></tr>
        </table>
      </div>
    </div>

    <table class="items">
      <thead>
        <tr>
          <th style="width:6%">NO.<span class="en">序号</span></th>
          <th style="width:40%">DESCRIPTION<span class="en">品名及规格</span></th>
          <th style="width:10%">QTY<span class="en">数量</span></th>
          <th style="width:10%">UNIT<span class="en">单位</span></th>
          <th style="width:17%">UNIT PRICE<span class="en">单价</span></th>
          <th style="width:17%">AMOUNT<span class="en">金额</span></th>
        </tr>
      </thead>
      <tbody>
        ${c}
        <tr class="total">
          <td colspan="5" class="r">TOTAL 合计</td>
          <td class="r">${e(s)} ${x(r)}</td>
        </tr>
      </tbody>
    </table>

    <div class="say"><b>SAY TOTAL 金额大写：</b>${e(s)} ${e(L(r))}</div>

    <div class="boxes">
      <div class="box">
        <div class="cap">Terms &amp; Conditions 条款</div>
        <ol>
          <li>PAYMENT 付款方式：T/T（30% deposit, 70% against copy of B/L；可按订单另行约定）</li>
          <li>TRADE TERM 贸易条款：FOB / CIF（以双方确认为准）</li>
          <li>LEAD TIME 交货期：收到定金后 30-45 天（视数量与工艺）</li>
          <li>本报价单有效期至 ${e(t.valid_until||"——")}，逾期需重新确认价格。</li>
          ${d?`<li>REMARKS 备注：${e(d)}</li>`:""}
        </ol>
      </div>
      ${p?`<div class="box">
        <div class="cap">Beneficiary 收款信息</div>
        <div class="rowline">
          <b>收款人</b>${e(p.beneficiary)}<br/>
          <b>开户行</b>${e(p.bankName)}<br/>
          <b>A/C NO. 账号</b>${e(p.accountNo)}<br/>
          <b>SWIFT CODE</b>${e(p.swift)}<br/>
          <b>银行地址</b>${e(p.bankAddress)}
        </div>
      </div>`:""}
    </div>

    <div class="sign">
      <div class="col"><div class="line">SELLER 卖方签章 / Authorized Signature</div></div>
      <div class="col"><div class="line">BUYER 买方确认 / Confirmed by Buyer</div></div>
    </div>

    ${k()}
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 300); };<\/script>
</body>
</html>`}function z(t,a,n=h){return E(t).then(({quotation:i,snapshot:o})=>{const s=R(i,o,a,n),r=window.open("","_blank");if(!r)throw new Error("弹窗被拦截，请允许弹出窗口后重试");r.document.open(),r.document.write(s),r.document.close()})}function H(t,a){return E(t).then(({quotation:n,snapshot:i})=>{const o=$(i),s=["No.","品名","规格","数量","单位","单价","金额"],r=[[`报价单号,${n.quotation_no}`,`客户,${a}`,`币制,${n.currency}`].join(`
`),s.join(","),...o.map((c,f)=>[f+1,c.name,c.spec,c.qty,c.unit,c.price.toFixed(2),c.amount.toFixed(2)].map(p=>`"${String(p).replace(/"/g,'""')}"`).join(",")),`"合计","","","","","${(Number(n.total_amount)||0).toFixed(2)}"`],d=new Blob(["\uFEFF"+r.join(`
`)],{type:"text/csv;charset=utf-8"}),l=URL.createObjectURL(d),u=document.createElement("a");u.href=l,u.download=`${n.quotation_no}.csv`,u.click(),URL.revokeObjectURL(l)})}export{h as D,C as S,g as a,A as b,L as c,k as d,H as e,x as f,z as p,O as q};
