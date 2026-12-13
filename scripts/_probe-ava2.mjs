import { chromium } from 'playwright';
import path from 'node:path';
const EXE=path.join(process.env.LOCALAPPDATA,'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe');
const br=await chromium.launch({executablePath:EXE});
const p=await (await br.newContext({viewport:{width:1440,height:1000}})).newPage();
await p.goto('http://127.0.0.1:8787/login',{waitUntil:'domcontentloaded'});
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2200);
await p.goto('http://127.0.0.1:8787/digital-staff',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2500);
const out=await p.evaluate(()=>{
  const img=document.querySelector('.nc-roster-ava img');
  if(!img) return {err:'no img'};
  const cs=getComputedStyle(img);
  const rules=[];
  for(const sh of document.styleSheets){
    let rs; try{rs=sh.cssRules}catch{continue}
    for(const r of rs){
      if(r.selectorText && /nc-roster-ava/.test(r.selectorText)) rules.push({sel:r.selectorText, css:r.style.cssText, href:(sh.href||'inline').split('/').pop()});
    }
  }
  const before=img.getBoundingClientRect();
  img.style.height='100%';
  const after=img.getBoundingClientRect();
  return {
    matches: img.matches('.nc-roster-ava img'),
    natural:[img.naturalWidth,img.naturalHeight], complete:img.complete,
    computed:{w:cs.width,h:cs.height,ar:cs.aspectRatio,objFit:cs.objectFit,pos:cs.position},
    ruleCount:rules.length, rules,
    before:[Math.round(before.width),Math.round(before.height)],
    afterForce100:[Math.round(after.width),Math.round(after.height)],
  };
});
console.log(JSON.stringify(out,null,1));
await br.close();
