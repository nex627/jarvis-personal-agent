import { chromium } from 'playwright';
import path from 'node:path';
const EXE=path.join(process.env.LOCALAPPDATA,'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe');
const B='http://127.0.0.1:8787', OUT=path.resolve('.shots/audit');
const br=await chromium.launch({executablePath:EXE});
const p=await (await br.newContext({viewport:{width:1440,height:1000}})).newPage();
await p.goto(B+'/login',{waitUntil:'domcontentloaded'});
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2500);
for(const [n,u] of [['knowledge','/knowledge'],['automation','/automation']]){
  await p.goto(B+u,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(2800);
  await p.screenshot({path:path.join(OUT,n+'.png'),fullPage:false});
  const s=await p.evaluate(()=>({
    tabs:[...document.querySelectorAll('[role="tab"]')].map(t=>t.textContent.trim()),
    rail:[...document.querySelectorAll('.nb-module-rail button, .nc-module-rail button')].map(b=>b.innerText.replace(/\n/g,' ')),
    navGroups:document.querySelectorAll('.nb-module-groups').length,
    h:[...document.querySelectorAll('h1,h2')].slice(0,2).map(x=>x.innerText),
  }));
  console.log(n,JSON.stringify(s));
}
await br.close();
