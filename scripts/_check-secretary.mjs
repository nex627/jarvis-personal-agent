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
await p.waitForTimeout(2600);
for (const [name,url] of [['chat','/chat'],['staff','/digital-staff']]) {
  await p.goto(B+url,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(3000);
  const t=await p.evaluate(()=>document.body.innerText);
  console.log(name,'含小秘书:',t.includes('小秘书'),'| 含运营中枢:',t.includes('运营中枢'),'| 含管理助手:',t.includes('管理助手'));
  await p.screenshot({path:path.join(OUT,'sec-'+name+'.png')});
}
// 名册「内部支撑」组里的条目
const ops=await p.evaluate(()=>{
  const secs=[...document.querySelectorAll('.nc-roster-section')];
  const s=secs.find(x=>x.innerText.includes('内部支撑'));
  return s? s.innerText.split('\n').slice(0,12):null;
});
console.log('内部支撑组:',JSON.stringify(ops));
await br.close();
