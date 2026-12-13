import { chromium } from 'playwright';
import path from 'node:path';
const EXE=path.join(process.env.LOCALAPPDATA,'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe');
const B='http://127.0.0.1:8787', OUT=path.resolve('.shots/plan');
const br=await chromium.launch({executablePath:EXE});
const p=await (await br.newContext({viewport:{width:1440,height:1000}})).newPage();
await p.goto(B+'/login',{waitUntil:'domcontentloaded'});
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2500);

// 1) 待办选中态
await p.goto(B+'/todo-center',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(1800);
const active=await p.evaluate(()=>[...document.querySelectorAll('.neo-nav-link')].filter(a=>a.classList.contains('is-active')).map(a=>(a.querySelector('span')?.textContent||'').trim()));
console.log('待办页 is-active =',JSON.stringify(active));
await p.screenshot({path:path.join(OUT,'todo-active.png')});

// 2) 智能体列表头像尺寸
await p.goto(B+'/digital-staff',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2500);
const ava=await p.evaluate(()=>{const b=document.querySelector('.nc-roster-ava');const i=b?.querySelector('img');const r1=b?.getBoundingClientRect(),r2=i?.getBoundingClientRect();return {box:[Math.round(r1?.width||0),Math.round(r1?.height||0)],img:[Math.round(r2?.width||0),Math.round(r2?.height||0)],radius:getComputedStyle(b).borderRadius};});
console.log('头像 =',JSON.stringify(ava));
await p.screenshot({path:path.join(OUT,'staff-96.png')});
await br.close();
