import { chromium } from 'playwright';
import path from 'node:path';
const EXE=path.join(process.env.LOCALAPPDATA,'ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe');
const B='http://127.0.0.1:8787';
const br=await chromium.launch({executablePath:EXE});
const p=await (await br.newContext({viewport:{width:1440,height:1000}})).newPage();
await p.goto(B+'/login',{waitUntil:'domcontentloaded'});
await p.locator('input[type="text"], input[name="username"]').first().fill('niuguangzu');
await p.locator('input[type="password"]').first().fill('admin123');
await p.locator('button[type="submit"]').first().click();
await p.waitForTimeout(2500);

const probe = async (label, url) => {
  await p.goto(B+url,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(2600);
  const r = await p.evaluate(() => {
    const cs = (el) => el ? getComputedStyle(el) : null;
    const h1 = document.querySelector('h1');
    const shell = document.querySelector('[data-page-shell-header]');
    const body = document.querySelector('[data-page-body]');
    const tabsWrap = document.querySelector('[data-page-shell-tabs], [data-auto-views], [data-todo-views], [data-kb-views]');
    const tabBtn = tabsWrap?.querySelector('button, a');
    // 页头高度：取 h1 的顶部到页面顶
    const headerRect = shell?.getBoundingClientRect();
    const h1Rect = h1?.getBoundingClientRect();
    // 卡片数（第一层子节点里 rounded border 的块）
    const main = body || document.querySelector('main') || document.body;
    const cards = [...main.querySelectorAll(':scope > div > div, :scope > div')].filter(el=>{
      const c = getComputedStyle(el); return parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderRadius) > 0;
    }).length;
    return {
      hasShell: !!shell,
      h1: h1 ? {text: h1.innerText.slice(0,20), size: cs(h1).fontSize, weight: cs(h1).fontWeight} : null,
      headerPad: headerRect ? `${Math.round(headerRect.height)}px 高` : null,
      bodyPadTop: body ? cs(body).paddingTop : null,
      tabBtn: tabBtn ? {size: cs(tabBtn).fontSize, pad: cs(tabBtn).padding, border: cs(tabBtn).borderBottomWidth} : null,
      tables: document.querySelectorAll('table').length,
      borderCards: cards,
    };
  });
  console.log(label, JSON.stringify(r,null,0));
};

await probe('待办   ', '/todo-center');
await probe('自动化 ', '/automation');
await probe('知识条目', '/knowledge');
await probe('知识文件', '/knowledge?tab=files');
await br.close();
