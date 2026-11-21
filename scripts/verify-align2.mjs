import { chromium } from 'playwright';
const CHROME='C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

async function run(BASE, LABEL, USER, PASS){
  const b=await chromium.launch({executablePath:CHROME,args:['--no-sandbox']});
  const c=await b.newContext({viewport:{width:1440,height:900}});
  try{
    const r=await c.request.post(BASE+'/api/auth/login',{data:{username:USER,password:PASS}});
    const sid=/happyclaw_session=([^;]+)/.exec(r.headers()['set-cookie']||'')?.[1];
    if(sid) await c.addCookies([{name:'happyclaw_session',value:sid,path:'/',domain:new URL(BASE).hostname}]);
    const p=await c.newPage();
    const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,160)));
    await p.goto(BASE+'/chat/main',{waitUntil:'domcontentloaded',timeout:30000});
    await p.waitForTimeout(5000);
    const d=await p.evaluate(()=>{
      const bx=(el)=>{if(!el)return null;const r=el.getBoundingClientRect();const s=getComputedStyle(el);return{x:Math.round(r.x),w:Math.round(r.width),right:Math.round(r.right),pl:s.paddingLeft};};
      const col=[...document.querySelectorAll('[data-chat-column]')].map(bx);
      const ta=document.querySelector('textarea');
      const inputBody=document.querySelector('[data-chat-input-body]');
      // 用 Range 量 AI 卡片第一个文字节点的真实起点
      const ai=document.querySelector('[data-chat-ai-card]');
      let aiTextX=null;
      if(ai){const w=document.createTreeWalker(ai,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){if(!n.nodeValue.trim())continue;const rg=document.createRange();rg.selectNodeContents(n);const rs=[...rg.getClientRects()].filter(r=>r.width>0&&r.height>0);if(rs.length){aiTextX=Math.round(rs[0].x);break;}}}
      const taX=ta?Math.round(ta.getBoundingClientRect().x):null;
      const ib=bx(inputBody);
      return {col,aiTextX,taX,inputCardX:ib?ib.x:null,inputCardPl:ib?ib.pl:null};
    });
    const pass=(name,ok,info)=>console.log(`${ok?'PASS':'FAIL'} 【${LABEL}】${name}${info?' — '+info:''}`);
    // 1) 两个 column 盒子同宽同起点
    const sameW=d.col.length>=2 && Math.abs(d.col[0].x-d.col[1].x)<=1 && Math.abs(d.col[0].w-d.col[1].w)<=1;
    pass('两个 data-chat-column 盒子同宽同起点',sameW,JSON.stringify(d.col));
    // 2) 消息文字起点 ≈ 输入框文字起点（差<=2px）
    const diff=d.aiTextX!=null&&d.taX!=null?Math.abs(d.aiTextX-d.taX):999;
    pass('消息文字与输入文字起点差<=2px',diff<=2,`消息=${d.aiTextX} 输入=${d.taX} 差=${diff}`);
    // 3) 输入框提示文字有留白：textarea 距卡片盒左边界 >=12px
    const pad=d.taX!=null&&d.inputCardX!=null?d.taX-d.inputCardX:0;
    pass('输入框提示文字保留留白(>=12px)',pad>=12,`textarea=${d.taX} card=${d.inputCardX} 留白=${pad}px cardPl=${d.inputCardPl}`);
    // 4) 0 崩溃
    pass('0 JS 崩溃',errs.length===0,errs.join(' | ')||'none');
  }finally{await b.close();}
}
await run('http://127.0.0.1:8787','本地','niuguangzu','Sanshi@2026');
await run('https://erp.sanshiai.com/base-test','测试服','admin','Sanshi@2026');
