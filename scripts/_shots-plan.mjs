import { chromium } from 'playwright';
import path from 'node:path';
const EXE = path.join(process.env.LOCALAPPDATA,'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe');
const B='http://127.0.0.1:8787', OUT=path.resolve('.shots/plan');
const br=await chromium.launch({executablePath:EXE});
const ctx=await br.newContext({viewport:{width:1440,height:960}});
const p=await ctx.newPage();
await p.goto(B+'/login',{waitUntil:'domcontentloaded'});
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill(process.env.SHOT_PASS||'admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2500);
for (const [name,url] of [['automation','/automation'],['knowledge','/knowledge']]) {
  await p.goto(B+url,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(2500);
  await p.screenshot({path:path.join(OUT,name+'.png')});
  const tabs=await p.evaluate(()=>[...document.querySelectorAll('[role="tab"]')].map(t=>t.textContent.trim()));
  console.log(name,'tabs=',JSON.stringify(tabs));
}
await br.close();
