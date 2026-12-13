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
await p.waitForTimeout(2400);
await p.goto(B+'/automation',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2200);
const info=await p.evaluate(()=>({
  groups:document.querySelectorAll('.nb-module-groups').length,
  tabs:[...document.querySelectorAll('[data-auto-views] button')].map(b=>b.innerText.trim()),
  cur:document.querySelector('[data-auto-views] button[aria-current="page"]')?.innerText.trim(),
  url:location.pathname+location.search,
}));
console.log('初始',JSON.stringify(info,null,1));
await p.locator('[data-auto-views] button', {hasText:'待确认'}).click();
await p.waitForTimeout(900);
console.log('点待确认',await p.evaluate(()=>location.pathname+location.search));
await p.reload({waitUntil:'domcontentloaded'});
await p.waitForTimeout(1800);
console.log('刷新后',await p.evaluate(()=>({url:location.pathname+location.search,cur:document.querySelector('[data-auto-views] button[aria-current="page"]')?.innerText.trim()})));
await p.screenshot({path:path.join(OUT,'auto-oneline.png')});
await br.close();
