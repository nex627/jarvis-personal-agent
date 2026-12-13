import { chromium } from 'playwright';
import path from 'node:path';
const EXE=path.join(process.env.LOCALAPPDATA,'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe');
const B='http://127.0.0.1:8787', OUT=path.resolve('.shots/subtraction');
const br=await chromium.launch({executablePath:EXE});
const p=await (await br.newContext({viewport:{width:1440,height:1000}})).newPage();
await p.goto(B+'/login',{waitUntil:'domcontentloaded'});
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2600);

const ok=[]; const bad=[];
const chk=(n,c,extra='')=>{ (c?ok:bad).push(n+(extra?' :: '+extra:'')); };

// 1 自动化
await p.goto(B+'/automation',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2600);
const a=await p.evaluate(()=>({
  tabs:[...document.querySelectorAll('[data-auto-views] button')].map(b=>b.textContent.trim()),
  kpi:!!document.querySelector('[data-auto-kpi]'),
  kpiText:document.querySelector('[data-auto-kpi]')?.innerText.replace(/\n/g,' ').slice(0,80),
  details:[...document.querySelectorAll('details summary')].map(s=>s.textContent.trim()).slice(0,3),
  hasOldNav:!!document.querySelector('.nb-module-groups'),
}));
chk('自动化页签=4',a.tabs.length===4,a.tabs.join('/'));
chk('无「运行概况」页签',!a.tabs.includes('运行概况'));
chk('无「自动化模板」页签',!a.tabs.includes('自动化模板'));
chk('无「系统规则」页签',!a.tabs.includes('系统规则'));
chk('KPI 一行存在',a.kpi,a.kpiText);
chk('系统规则折叠在页底',a.details.length>0,a.details.join('|'));
await p.screenshot({path:path.join(OUT,'automation.png')});

// 旧链接兜底
await p.goto(B+'/automation?tab=overview',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2000);
const legacy=await p.evaluate(()=>document.querySelector('[data-auto-views] button[aria-current="page"]')?.textContent.trim());
chk('?tab=overview 落「自动化」',legacy==='自动化',String(legacy));

// 2 知识库
await p.goto(B+'/knowledge',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2600);
const k=await p.evaluate(()=>({
  tabs:[...document.querySelectorAll('[data-kb-views] button')].map(b=>b.textContent.trim()),
  head:document.querySelector('.text-sm.font-semibold')?.textContent.trim(),
  body:document.body.innerText.slice(0,2000),
}));
chk('知识库页签=2',k.tabs.length===2,k.tabs.join('/'));
chk('标题不含「资产库」',!k.body.includes('资产库'));
chk('无「待审核草稿」假徽标',!k.body.includes('待审核草稿'));
await p.screenshot({path:path.join(OUT,'knowledge-entries.png')});

// 文件页签
await p.goto(B+'/knowledge?tab=files',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(3000);
const files=await p.evaluate(()=>({
  cur:document.querySelector('[data-kb-views] button[aria-current="page"]')?.textContent.trim(),
  text:document.body.innerText,
}));
const m=files.text.match(/(\d+)\s*篇/);
chk('文件页签选中',files.cur==='文件',String(files.cur));
chk('文件页签有真实文档',!!m, m?('文档 '+m[1]+' 篇'):'未找到篇数');
await p.screenshot({path:path.join(OUT,'knowledge-files.png')});

// 3 待办
await p.goto(B+'/todo-center',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2400);
const t=await p.evaluate(()=>({
  kpi:!!document.querySelector('[data-todo-kpi]'),
  views:[...document.querySelectorAll('[data-todo-views] button')].map(b=>b.textContent.replace(/\s+/g,'').slice(0,10)),
}));
chk('待办无 KPI 卡',!t.kpi);
chk('待办视图仍在',t.views.length>=5,t.views.join('/'));
await p.screenshot({path:path.join(OUT,'todo.png')});

// 4 方案库新家
await p.goto(B+'/crm/proposals',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2400);
const pr=await p.evaluate(()=>({url:location.pathname, text:document.body.innerText.slice(0,600)}));
chk('/crm/proposals 可打开',pr.url==='/crm/proposals');
chk('页面含「客户与商机」栏',pr.text.includes('客户与商机'));
await p.screenshot({path:path.join(OUT,'proposals.png')});

console.log('\n通过 '+ok.length+' 项：\n - '+ok.join('\n - '));
if(bad.length) console.log('\n未通过 '+bad.length+' 项：\n - '+bad.join('\n - '));
await br.close();
process.exit(bad.length?1:0);
