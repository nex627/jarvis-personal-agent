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
await p.waitForTimeout(2300);
await p.goto(B+'/automation',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2200);
const dump=async(tag)=>{
  const s=await p.evaluate(()=>({
    groups:[...document.querySelectorAll('.nb-module-groups button')].map(b=>({t:b.innerText.replace(/\n/g,' '),pressed:b.getAttribute('aria-pressed')})),
    tools:[...document.querySelectorAll('.nb-module-tools button')].map(b=>({t:b.innerText,cur:b.getAttribute('aria-current')})),
    url:location.pathname+location.search,
    h2:[...document.querySelectorAll('h1,h2')].slice(0,3).map(h=>h.innerText),
  }));
  console.log(tag,JSON.stringify(s,null,1));
};
await dump('初始');
// 点第二个大段「确认与记录」
await p.locator('.nb-module-groups button').nth(1).click();
await p.waitForTimeout(900);
await dump('点 确认与记录');
// 点第三个大段「模板与任务」
await p.locator('.nb-module-groups button').nth(2).click();
await p.waitForTimeout(900);
await dump('点 模板与任务');
await p.screenshot({path:path.join(OUT,'auto-templates.png')});
// 再点当前组（应无反应）
await p.locator('.nb-module-groups button').nth(2).click();
await p.waitForTimeout(600);
await dump('再点当前组');
await br.close();
