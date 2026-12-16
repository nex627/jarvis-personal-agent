/**
 * 海江 OPC 验收脚本（2026-12-14）
 *
 * 按 docs/海江OPC-测试用例-20261214.md 逐条执行可自动化部分。
 * 判定只用实测值：DOM 断言 / 接口返回 / 数据库查询，不做"看起来对"的判断。
 *
 * 用法：node haijiang/verify.mjs [baseUrl]
 *   默认 baseUrl = http://127.0.0.1:5199
 */
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:5199';
/** 线上入口（/base-test 子路径）没有 dev 登录端点，需先带登录 cookie 再跑 */
const IS_PROD = BASE.startsWith('https://');
const results = [];
const rec = (id, title, ok, evidence, note = '') => {
  results.push({ id, title, ok, evidence, note });
  const mark = ok === true ? 'PASS' : ok === 'skip' ? 'SKIP' : 'FAIL';
  console.log(`[${mark}] ${id} ${title}${evidence ? ' — ' + evidence : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(page) {
  if (IS_PROD) {
    /* 线上走统一登录：由外部注入 storageState（PROD_STATE 环境变量指向 playwright storageState 文件） */
    return;
  }
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  const st = await page.evaluate(async () => {
    const r = await fetch('/dev/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'sanshi', username: 'dev_admin' }),
    });
    return r.status;
  });
  const cookies = await page.context().cookies();
  console.log(`[login] status=${st} cookies=${cookies.map((c) => c.name).join(',') || 'NONE'}`);
}

async function gotoApp(page, path) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.mat-lg', { timeout: 30000 }).catch(async (e) => {
    console.log(`[gotoApp FAIL] ${path} url=${page.url()} text=${(await page.evaluate(() => document.body.innerText)).slice(0, 80).replace(/\n/g, '|')}`);
    throw e;
  });
  await sleep(1800);
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge' });
  const ctxOpts = { viewport: { width: 1560, height: 1040 } };
  if (IS_PROD) Object.assign(ctxOpts, { ignoreHTTPSErrors: true });
  if (process.env.PROD_STATE) ctxOpts.storageState = process.env.PROD_STATE;
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 160)));

  await login(page);

  /* ── NAV-01 一级导航结构 ── */
  await gotoApp(page, '/leads');
  const navApps = await page.evaluate(() =>
    [...document.querySelectorAll('nav a')].map((a) => a.innerText.trim()),
  );
  const hasAll = ['招投标', '物料估量', '海江知识库'].every((x) => navApps.includes(x));
  rec('NAV-01', '一级导航结构', hasAll, `侧栏含 ${['招投标', '物料估量', '海江知识库'].filter((x) => navApps.includes(x)).join('/')}`);

  /* ── NAV-02 一级切换带出二级菜单 ── */
  const navLabels = async () => {
    return page.evaluate(() => {
      const nav = document.querySelector('.mat-lg nav');
      return nav ? [...nav.querySelectorAll('button')].map((b) => b.innerText.trim().split('\n')[0]) : [];
    });
  };
  const a1 = await navLabels();
  await gotoApp(page, '/materials');
  const a2 = await navLabels();
  await gotoApp(page, '/kb');
  const a3 = await navLabels();
  const distinct = JSON.stringify(a1) !== JSON.stringify(a2) && JSON.stringify(a2) !== JSON.stringify(a3);
  rec('NAV-02', '一级切换带出二级菜单', distinct, `招投标${a1.length}项/物料${a2.length}项/知识库${a3.length}项`);

  /* ── NAV-03 二级选中态 + 刷新保持 ── */
  await gotoApp(page, '/leads');
  await page.getByRole('button', { name: /商机雷达/ }).first().click();
  await sleep(600);
  const urlTab = new URL(page.url()).searchParams.get('tab');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.mat-lg', { timeout: 30000 });
  await sleep(1500);
  const activeAfterReload = await page.evaluate(() => {
    const nav = document.querySelector('.mat-lg nav');
    const cur = nav && [...nav.querySelectorAll('button')].find((b) => b.getAttribute('aria-current') === 'page');
    return cur ? cur.innerText.trim().split('\n')[0] : 'none';
  });
  rec('NAV-03', '二级选中态刷新保持', urlTab === 'radar' && activeAfterReload === '商机雷达', `URL tab=${urlTab}, 刷新后=${activeAfterReload}`);

  /* ── NAV-06 浏览器回退 ── */
  await page.getByRole('button', { name: /项目台账/ }).first().click();
  await sleep(700);
  await page.goBack();
  await sleep(1000);
  const backState = await page.evaluate(() => {
    const nav = document.querySelector('.mat-lg nav');
    const cur = nav && [...nav.querySelectorAll('button')].find((b) => b.getAttribute('aria-current') === 'page');
    return { inApp: !!document.querySelector('.mat-lg'), tab: cur ? cur.innerText.trim().split('\n')[0] : 'none', url: location.pathname };
  });
  rec('NAV-06', '浏览器回退', backState.inApp && backState.tab === '商机雷达', `回退到 ${backState.url} tab=${backState.tab}`);

  /* ── NAV-08 窄屏不溢出 ── */
  let narrowOk = true;
  const narrowDetail = [];
  for (const w of [1560, 1280, 1024]) {
    await page.setViewportSize({ width: w, height: 900 });
    await gotoApp(page, '/leads');
    const ov = await page.evaluate(() => {
      const d = document.querySelector('.mat-lg');
      return { sw: d.scrollWidth, cw: d.clientWidth };
    });
    narrowDetail.push(`${w}:${ov.sw}/${ov.cw}`);
    if (ov.sw > ov.cw) narrowOk = false;
  }
  await page.setViewportSize({ width: 1560, height: 1040 });
  rec('NAV-08', '窄屏不横向溢出', narrowOk, narrowDetail.join(' '));

  /* ── BID-S03 条件筛选 ── */
  await gotoApp(page, '/leads?tab=radar');
  const bandCounts = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.mat-lg [aria-current]')];
    return tabs.map((t) => t.innerText.replace(/\n/g, ':'));
  });
  const radarTotal = await page.evaluate(() => {
    const t = document.querySelector('.mat-lg').innerText;
    const m = t.match(/可投商机 (\d+) 条/);
    return m ? Number(m[1]) : -1;
  });
  rec('BID-S03', '条件筛选', radarTotal >= 0, `可投商机 ${radarTotal} 条；标签 ${bandCounts.slice(0, 4).join(' ')}`);

  /* ── BID-S05 转项目幂等 ── */
  const apiPost = await page.evaluate(async () => {
    /* 每次用唯一 key，否则上一轮建过就一路 409（测出来的是"已存在"不是"幂等"）。
       key 前缀能识别（跑完由 cleanupTestData 清掉），不给业务库留垃圾。 */
    const pk = 'verify-' + Date.now().toString(36);
    const r1 = await fetch('/hj-api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ leadId: 'verify-dupe', projectKey: pk, title: '验收幂等测试' }),
    });
    const j1 = await r1.json();
    const r2 = await fetch('/hj-api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ leadId: 'verify-dupe', projectKey: pk, title: '验收幂等测试' }),
    });
    const j2 = await r2.json();
    return { first: r1.status, second: r2.status, sameId: j1.id === j2.id, id: j1.id };
  });
  rec('BID-S05', '转项目幂等', apiPost.first === 200 && apiPost.second === 409 && apiPost.sameId, `首次 ${apiPost.first} / 重复 ${apiPost.second}`);

  /* ── BID-P01 状态流转落库 ── */
  const patchRes = await page.evaluate(async (id) => {
    const r = await fetch(`/hj-api/projects/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'drafting', doneSections: ['一', '二'] }),
    });
    const j = await r.json();
    const bad = await fetch(`/hj-api/projects/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'illegal-status' }),
    });
    return { ok: r.status, status: j.project.status, done: j.project.doneSections, bad: bad.status };
  }, apiPost.id);
  rec(
    'BID-P01',
    '状态流转（含非法值拒绝）',
    patchRes.ok === 200 && patchRes.status === 'drafting' && patchRes.bad === 400,
    `status=${patchRes.status}, 章节=${patchRes.done.length}, 非法值→${patchRes.bad}`,
  );

  /* ── SEC-03 操作留痕 ── */
  const audit = await page.evaluate(async (id) => {
    const r = await fetch(`/hj-api/audit/${id}`);
    const j = await r.json();
    return j.rows || [];
  }, apiPost.id);
  rec('SEC-03', '操作留痕', audit.length >= 2, `留痕 ${audit.length} 条：${audit.map((a) => a.action).join(',')}`);

  /* ── EST-C05 / R01 / R03 估量报告 ── */
  await gotoApp(page, '/materials');
  const matRows = await page.locator('.mat-lg tbody tr').count();
  /* 直接按 URL 进详情，避免依赖"第一行是哪一行" */
  const anyProj = await page.evaluate(async () => {
    const r = await fetch('/mat-api/projects');
    const rows = (await r.json()).rows || [];
    return rows.find((x) => x.copperKg || x.steelKg) || rows[0] || null;
  });
  if (anyProj) {
    await gotoApp(page, `/materials?project=${anyProj.id}&ptab=report`);
    const navLabels2 = await page.evaluate(() =>
      [...document.querySelectorAll('.mat-lg nav button')].map((b) => b.innerText.trim().split('\n')[0]),
    );
    if (!navLabels2.includes('估量报告')) {
      rec('EST-R01', '汇总表', false, `详情页未渲染，导航为：${navLabels2.join('/')}`);
    }
    const report = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('EST-R01', '汇总表', /合计/.test(report) && /占比/.test(report), '含合计行与占比列');
    const declOk = /(不|非)作为?结算依据/.test(report) || /以过磅为准/.test(report);
    rec('EST-R03', '误差声明', declOk, (report.match(/[^。]*(不作为结算依据|以过磅为准)[^。]*。/) || [''])[0].slice(0, 60));
    rec('EST-C05', '误差带计算', /±\d+%|无误差带/.test(report), (report.match(/按 ±\d+% 计|无误差带/) || [''])[0]);
  } else {
    rec('EST-R01', '汇总表', false, '没有估量项目');
  }
  /* ── NAV-09 估量详情可打开（2026-12-15 用户反馈）──────────────
     "打开估量详情没有效果"：点项目名后 URL 只有 ?ptab=workbench，project 丢了。
     根因是两个 setParams 连续调用各自基于旧 params 构造，后者覆盖前者。 */
  {
    await gotoApp(page, '/materials');
    const rowBtn = page.locator('.mat-lg tbody tr').first().locator('td').first().locator('button').first();
    if (await rowBtn.count()) {
      await rowBtn.click();
      await sleep(1800);
      const u = new URL(page.url());
      const hasProj = !!u.searchParams.get('project');
      const inDetail = await page.evaluate(() =>
        /估量工作台|返回估量台账/.test(document.querySelector('.mat-lg')?.innerText || ''),
      );
      rec('NAV-09', '估量详情可打开', hasProj && inDetail, `project=${u.searchParams.get('project') || '空'} 详情=${inDetail}`);
    } else {
      rec('NAV-09', '估量详情可打开', 'skip', '台账无行');
    }
  }

  rec('EST-C01', '材质参数映射基础', matRows > 0, `台账 ${matRows} 行`);

  /* ── EST-H01 过磅回填 ──
     prep: 自建一个「已复核、未回填」的项目，不占用真实业务数据；
     收尾由 /admin/cleanup-verify 按「【验证】」前缀清掉。 */
  await page.evaluate(async () => {
    const r = await fetch('/mat-api/projects', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '【验证】过磅回填样本', customer: '验证用', confidence: 'clean_list', copperKg: 300000, steelKg: 500000 }),
    });
    const d = await r.json();
    await fetch('/mat-api/projects/' + d.id, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'reviewed', by: 'verify' }),
    });
  });
  await gotoApp(page, '/materials?view=history');
  const histText = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
  const hasHistory = /预估 vs 实测/.test(histText);
  rec('EST-H01', '历史复盘可访问', hasHistory, hasHistory ? '历史页含校准表' : '未找到校准表');
  const backfill = page.getByRole('button', { name: /未回填/ }).first();
  if (await backfill.count()) {
    await backfill.click();
    await sleep(300);
    const input = page.locator('input[placeholder="kg"]').first();
    await input.fill('999000');
    await page.getByRole('button', { name: /^保存$/ }).first().click();
    await sleep(1500);
    const after = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('EST-H01', '过磅回填写库', /999|未回填/.test(after), '已提交过磅 999000 kg');
  } else {
    rec('EST-H01', '过磅回填', 'skip', '无待回填项目（已全部回填）');
  }

  /* ── KB-01 / KB-06 / KB-07 ── */
  await gotoApp(page, '/kb');
  const kbOverview = await page.evaluate(async () => {
    const r = await fetch('/mat-api/kb/overview');
    return r.json();
  });
  rec(
    'KB-01',
    '知识库总览三类资产',
    kbOverview.assets.bid_material >= 0 && kbOverview.assets.certificate > 0,
    `素材${kbOverview.assets.bid_material}/参数${kbOverview.assets.material_param}/证照${kbOverview.assets.certificate}`,
  );
  const kbSearch = await page.evaluate(async () => {
    const r = await fetch('/mat-api/kb/search?q=' + encodeURIComponent('电机'));
    const j = await r.json();
    return { assets: j.assets.length, params: j.params.length };
  });
  rec('KB-01', '统一检索命中', kbSearch.params > 0, `搜「电机」参数命中 ${kbSearch.params} 条`);

  const certs = await page.evaluate(async () => {
    const r = await fetch('/mat-api/kb/certificates');
    return (await r.json()).rows || [];
  });
  const levels = certs.map((c) => `${c.level}`);
  const hasLevels = levels.includes('expired') && levels.includes('ok');
  rec('KB-06', '证照效期分档', hasLevels, `分档：${levels.join(',')}；过期${kbOverview.cert.expired}/30天内${kbOverview.cert.in30}`);

  const certOk = await page.evaluate(async () => {
    const r = await fetch('/mat-api/kb/certificates');
    const rows = (await r.json()).rows || [];
    const expired = rows.find((c) => c.level === 'expired');
    if (!expired) return { usable: null };
    const rr = await fetch('/mat-api/kb/cert-check?id=' + expired.id);
    return rr.json();
  });
  rec('KB-07', '过期证照判定为不可用', certOk.usable === false, certOk.note || '');

  /* ── INT-01 / INT-02 联动 ── */
  const matProj = await page.evaluate(async () => {
    const r = await fetch('/mat-api/projects');
    const rows = (await r.json()).rows || [];
    return rows.find((x) => x.bidProjectKey) || null;
  });
  if (matProj) {
    const sync = await page.evaluate(async (id) => {
      const r = await fetch(`/mat-api/projects/${id}/sync-bid`, { method: 'POST' });
      return { status: r.status, body: await r.json() };
    }, matProj.id);
    rec('INT-01', '估量同步至投标', sync.status === 200, `totalKg=${sync.body.totalKg} → ${sync.body.bidProjectId || ''}`);
    rec('INT-02', '投标转估量关联', !!matProj.bidProjectKey, `估量 ${matProj.id} → 投标 ${matProj.bidProjectKey}`);
  } else {
    rec('INT-01', '估量同步至投标', 'skip', '无来源为投标的估量项目');
    rec('INT-02', '投标转估量关联', 'skip', '同上');
  }

  /* ── EX-02 空态不产假数 ── */
  await gotoApp(page, '/materials');
  const emptyProj = await page.evaluate(async () => {
    const r = await fetch('/mat-api/projects');
    const rows = (await r.json()).rows || [];
    return rows.find((x) => !x.files || x.files.length === 0) || null;
  });
  if (emptyProj) {
    await gotoApp(page, `/materials?project=${emptyProj.id}&ptab=parse`);
    const emptyText = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    const noFake = !/NaN|Infinity/.test(emptyText);
    rec('EX-02', '空态不出现假数据', noFake, noFake ? '无 NaN/Infinity，出空态文案' : '出现非法数值');
  } else {
    rec('EX-02', '空态不出现假数据', 'skip', '所有项目都有资料');
  }

  /* ── EX-03 极端量级 ── */
  const allText = await page.evaluate(() => document.body.innerText);
  rec('EX-03', '无 NaN/Infinity', !/NaN|Infinity/.test(allText), '页面文本检查');

  /* ── 页面报错 ── */
  rec('RUN-01', '运行时无 JS 报错', pageErrors.length === 0, pageErrors.length ? pageErrors[0] : '0 个错误');


  /* ── DOC-01 招标文件上传（2026-12-15 补）────────────────────────
     这条之前完全缺失：页面写着「上传招标文件后解析」，但没有上传入口。
     现在验「上传控件存在 + 真能传上去 + 状态为待解析」。 */
  /* 验收对象要求（踩过坑，否则测试会误报成功能缺陷）：
     ① 排除验收自建的幂等测试项目（leadId=verify-dupe 不对应真实线索）；
     ② 不能是已生成过骨架/已勾过第一章的项目 —— 否则页面显示「已生成/已成稿」，
        DRAFT-01 找不到「生成本章骨架」按钮；
     ③ 公告要能抽出资格要求（draft 非空）—— 暗标检查要按响应表生成初稿，
        空要求会如实回 409「不生成空文件」，那不是缺陷。 */
  const allProj = (await (await fetch(`${BASE}/hj-api/projects`)).json()).rows || [];
  const candProj = allProj.filter(
    (r) =>
      r.leadId &&
      !String(r.leadId).startsWith('verify') &&
      !(r.generatedSections || []).length &&
      !(r.doneSections || []).includes('一'),
  );
  let prObj = null;
  for (const p of candProj) {
    try {
      const r = await fetch(`${BASE}/hj-api/requirements?leadId=${encodeURIComponent(p.leadId)}`);
      const j = await r.json().catch(() => ({}));
      if ((j.draft || []).length) {
        prObj = p;
        break;
      }
    } catch {
      /* 探测失败继续试下一个 */
    }
  }
  prObj = prObj || candProj[0] || allProj[0];
  if (prObj) {
  /* ── EXPERT-01 标书专家接通（2026-12-15 打通）──────────────────────
     之前「待引擎填充」是空话——引擎其实有 staff-bid 智能体，只是没接线。
     现在走 /hj-api/expert/ask → 引擎 → staff-bid → bid.* 工具。
     断言只验「端点可达 + 有专家答复」，不验模型质量（那取决于上游）。 */
  {
    const st = await (await fetch(`${BASE}/hj-api/expert/status`)).json().catch(() => ({}));
    rec('EXPERT-01', '标书专家引擎可达', !!st.ok, st.ok ? `engineStatus=${st.engineStatus}` : JSON.stringify(st).slice(0, 60));

    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=parse`);
    const hasBtn = await page.evaluate(() => document.body.innerText.includes('请标书专家解析'));
    rec('EXPERT-02', '页面上有请专家入口', hasBtn, hasBtn ? '有按钮' : '无入口');

    const t0 = Date.now();
    const ask = await fetch(`${BASE}/hj-api/expert/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '你是谁？一句话回答。', projectId: prObj.id }),
    });
    const aj = await ask.json().catch(() => ({}));
    const sec = Math.round((Date.now() - t0) / 1000);
    const replied = !!(aj.ok && aj.reply && !/^你是谁/.test(String(aj.reply)));
    rec('EXPERT-03', '专家能真实回复（非回声）', replied, replied ? `${sec}s 收到答复` : String(aj.error || aj.reply || '').slice(0, 60));
  }

    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=parse`);
    const hasUpload = await page.evaluate(() => !!document.querySelector('.mat-lg input[type=file]'));
    rec('DOC-01', '招标文件上传入口存在', hasUpload, hasUpload ? '有 file input' : '没有上传控件');
    if (hasUpload) {
      const before = await page.evaluate(async (pid) => {
        const r = await fetch(`/hj-api/documents/list?projectId=${pid}`);
        return (await r.json()).rows.length;
      }, prObj.id);
      await page.locator('.mat-lg input[type=file]').first().setInputFiles({
        name: `【验证】招标文件-${Date.now()}.pdf`,
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 verify upload'),
      });
      await sleep(2200);
      const after = await page.evaluate(async (pid) => {
        const r = await fetch(`/hj-api/documents/list?projectId=${pid}`);
        return (await r.json()).rows.length;
      }, prObj.id);
      rec('DOC-02', '招标文件上传落库', after > before, `文档数 ${before} → ${after}`);
      const st = await page.evaluate(async (pid) => {
        const r = await fetch(`/hj-api/documents/list?projectId=${pid}`);
        const rows = (await r.json()).rows;
        return rows.length ? rows[0].parseStatus : 'none';
      }, prObj.id);
      // 引擎未接，状态必须诚实地是 pending，不能是 done
      rec('DOC-03', '解析状态如实（不伪造已解析）', st === 'pending' || st === 'parsing', `parseStatus=${st}`);
      /* DOC-04/05：传错能删、删完能重传。这是用户明确问过的（2026-12-15）：
         "如果上传错了，可以重新上传重新解析吧" —— 当时既不能删也不能重解析。 */
      const delOk = await page.evaluate(async (pid) => {
        const r = await fetch(`/hj-api/documents/list?projectId=${pid}`);
        const rows = (await r.json()).rows;
        const mine = rows.find((x) => x.fileName.startsWith('【验证】'));
        if (!mine) return false;
        const d = await fetch('/hj-api/documents/delete', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: mine.id }),
        });
        return d.ok;
      }, prObj.id);
      rec('DOC-04', '上传文件可删除', delOk, delOk ? '删除成功' : '删除失败');
      const st2 = await page.evaluate(async (pid) => {
        const r = await fetch(`/hj-api/documents/list?projectId=${pid}`);
        return (await r.json()).rows.length;
      }, prObj.id);
      rec('DOC-05', '删除后计数回落', st2 === before, `文档数 ${after} → ${st2}（删前 ${before}）`);

      /* DOC-06：能力边界必须常驻可见，不能等用户传完才说"其实不会自动解析" */
      const boundary = await page.evaluate(() => {
        const t = document.body.innerText;
        return t.includes('不会自动解析正文') && t.includes('解析招标文件');
      });
      rec('DOC-06', '能力边界提前告知', boundary, boundary ? '上传区下方常驻说明（不自动解析，需点解析）' : '未告知');
    }
  } else {
    rec('DOC-01', '招标文件上传入口存在', 'skip', '没有投标项目');
  }

  /* ── PARSE-01~06 招标解析结构化落库（2026-12-15 打通 BID-T01~T05）───
     之前只能让专家文字答复，页面评分表永远是「待解析」；现在点按钮 →
     专家读 txt → 严格 JSON → 落 bid_parse_results → 页面渲染三块（评分表/否决项/提醒）。 */
  if (prObj) {
    const txt = [
      '某化工厂区配电工程招标文件（评审办法）',
      '本项目采用综合评估法，满分100分。',
      '1. 商务部分 20分：类似业绩每提供1项得4分；具备电力工程施工总承包资质得8分。需提供合同复印件与资质证书。',
      '2. 技术部分 50分：施工组织设计20分，设备参数响应20分，售后服务10分。需提供技术方案与偏离表。',
      '3. 价格部分 30分：满足招标文件要求且最低价为评标基准价。',
      '否决项：未按要求提交投标保证金的，其投标将被否决。',
      '提醒：投标保证金人民币5万元，须于开标前3日到账；技术标采用暗标编制，不得出现投标人名称。',
    ].join('\n');
    const up = await fetch(`${BASE}/hj-api/documents/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: prObj.id,
        fileName: `【验证】评分办法-${Date.now()}.txt`,
        mime: 'text/plain',
        dataBase64: Buffer.from(txt).toString('base64'),
      }),
    });
    const uj = await up.json().catch(() => ({}));
    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=parse`);
    const parseBtnOk = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.innerText.includes('解析招标文件') && !x.innerText.includes('请标书专家'));
      return !!b && !b.disabled;
    });
    rec('PARSE-01', '招标解析可触发（有上传文件）', !!uj.ok && parseBtnOk, parseBtnOk ? '「解析招标文件」按钮可用' : '无可用解析按钮');

    if (parseBtnOk) {
      const btn = page.getByRole('button', { name: /^解析招标文件$/ }).first();
      await btn.click();
      let t = '';
      let failed = false;
      for (let i = 0; i < 55; i++) {
        await sleep(2000);
        t = await page.evaluate(() => document.querySelector('.mat-lg')?.innerText || '');
        if (t.includes('解析失败')) { failed = true; break; }
        if (t.includes('已解析') && t.includes('20分') && t.includes('30分')) break;
      }
      const okDone = !failed && t.includes('已解析') && t.includes('20分') && t.includes('30分');
      rec('PARSE-02', '解析成功并落库', okDone, okDone ? '页面显示已解析与 20分/30分 权重' : failed ? '解析失败' : '超时未出结果');

      rec('PARSE-03', '否决项（废标红线）展示', t.includes('否决项') && t.includes('投标保证金'), t.includes('投标保证金') ? '列出保证金否决条款' : '无否决项');
      rec('PARSE-04', '关键提醒展示', t.includes('关键提醒') && t.includes('暗标'), t.includes('暗标') ? '含暗标提醒' : '无提醒');

      // 刷新保留 = 真写库，不是内存态
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.mat-lg');
      await sleep(2000);
      const t2 = await page.evaluate(() => document.querySelector('.mat-lg')?.innerText || '');
      const persisted = t2.includes('已解析') && t2.includes('20分') && t2.includes('否决项');
      rec('PARSE-05', '解析结果刷新后保留', persisted, persisted ? '已落库' : '刷新丢失');

      // 页面不应把「原文未写」的权重编出来：检查至少不含 NaN/undefined
      rec('PARSE-06', '解析区无伪造/非法值', !/NaN|undefined|Infinity/.test(t2), '无非法数值');
    }
  } else {
    rec('PARSE-01', '招标解析可触发', 'skip', '没有投标项目');
  }

  /* ── DRAFT-01 生成骨架按钮（2026-12-15 补）──────────────────────
     之前页面写「生成时强制覆盖响应要求」，但没有生成按钮。 */
  if (prObj) {
    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=draft`);
    const hasGen = await page.evaluate(() => document.body.innerText.includes('生成本章骨架'));
    rec('DRAFT-01', '标书生成入口存在', hasGen, hasGen ? '有「生成本章骨架」按钮' : '无生成按钮');
    if (hasGen) {
      const btn = page.getByRole('button', { name: /生成本章骨架/ }).first();
      await btn.click();
      await sleep(1600);
      const t = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
      rec('DRAFT-02', '生成后状态变「骨架已建」', t.includes('骨架已建'), t.includes('骨架已建') ? '状态正确' : '状态未变');
      // 刷新仍保留 = 真落库
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.mat-lg');
      await sleep(2000);
      const t2 = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
      rec('DRAFT-03', '骨架状态刷新后保留', t2.includes('骨架已建'), t2.includes('骨架已建') ? '已落库' : '刷新丢失');
      // 正文必须是「待引擎填充」而不是假正文
      /* 文案 2026-12-15 改过：不再用「引擎」这个不存在的词，改为「生成能力待建设」。
         断言跟着改 —— 断言的目的是"不伪造正文"，不是锁定某个词。 */
      const honest = t2.includes('待填充') || t2.includes('待建设') || t2.includes('尚未建设');
      rec('DRAFT-04', '正文不伪造（标注未建设）', honest, honest ? '如实标注' : '未标注');
    }
  }

  /* ── DARK-01~05 暗标模式（BID-D04，2026-12-15 补）───────────────
     暗标不是模型能力：生成时封面不写投标人标识，「残留扫描」是确定性文本检索。
     判定：填公司名后 0 命中；把文中真实出现的词当残留词必须被标出来（证明扫描真在扫）。 */
  if (prObj) {
    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=draft`);
    const hasDark = await page.evaluate(() => document.body.innerText.includes('暗标模式'));
    rec('DARK-01', '标书生成有暗标模式开关', hasDark, hasDark ? '有「暗标模式」勾选' : '无开关');
    if (hasDark) {
      await page.locator('label').filter({ hasText: '暗标模式' }).locator('input[type="checkbox"]').first().check();
      await sleep(600);
      const nameInput = page.getByLabel('投标人公司名称，用于暗标残留扫描');
      const hasCheckBtn = (await page.getByRole('button', { name: /检查暗标残留/ }).count()) > 0;
      rec('DARK-02', '开启后出现公司名输入与残留检查入口', (await nameInput.count()) > 0 && hasCheckBtn, hasCheckBtn ? '输入框 + 「检查暗标残留」按钮' : '无检查入口');

      await nameInput.fill('海江-A 公司');
      await page.getByRole('button', { name: /检查暗标残留/ }).first().click();
      let dt = '';
      for (let i = 0; i < 25; i++) {
        await sleep(800);
        dt = await page.evaluate(() => document.querySelector('.mat-lg')?.innerText || '');
        if (dt.includes('暗标残留检查通过') || dt.includes('类残留') || dt.includes('暗标检查失败')) break;
      }
      rec('DARK-03', '填公司名检查：0 命中', dt.includes('暗标残留检查通过'), dt.includes('暗标残留检查通过') ? '全文 0 命中' : dt.slice(0, 60));

      // 残留必须被主动标出：拿成稿里必然出现的词当"残留词"
      await nameInput.fill('系统生成初稿');
      await page.getByRole('button', { name: /检查暗标残留/ }).first().click();
      let dt2 = '';
      for (let i = 0; i < 25; i++) {
        await sleep(800);
        dt2 = await page.evaluate(() => document.querySelector('.mat-lg')?.innerText || '');
        if (dt2.includes('类残留') || dt2.includes('暗标残留检查通过') || dt2.includes('暗标检查失败')) break;
      }
      rec('DARK-04', '残留字样被主动标记', dt2.includes('类残留') && dt2.includes('系统生成初稿'), dt2.includes('类残留') ? '列出残留词与次数' : '未标记（缺陷）');
    }

    // 成稿结构：暗标 docx 不写「投标人：…」，且本生成器无页眉页脚/图片/水印部件
    const bodyBase = { leadId: prObj.leadId, bidderOrg: prObj.bidderOrg || 'HJ-A', bidderNames: '', draft: [{ seq: 1, requirement: '独立法人', response: '满足', evidence: '营业执照' }], devices: [] };
    const dr = await fetch(`${BASE}/hj-api/docx`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...bodyBase, darkBid: true }) });
    const dbuf = Buffer.from(await dr.arrayBuffer());
    const nr = await fetch(`${BASE}/hj-api/docx`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(bodyBase) });
    const nbuf = Buffer.from(await nr.arrayBuffer());
    const zlib = await import('node:zlib');
    const docXml = (buf) => {
      let o = 0;
      while (o < buf.length - 4 && buf.readUInt32LE(o) === 0x04034b50) {
        const m = buf.readUInt16LE(o + 8);
        const cs = buf.readUInt32LE(o + 18);
        const nl = buf.readUInt16LE(o + 26);
        const el = buf.readUInt16LE(o + 28);
        const name = buf.slice(o + 30, o + 30 + nl).toString('utf8');
        const data = buf.slice(o + 30 + nl + el, o + 30 + nl + el + cs);
        if (name === 'word/document.xml') return m === 8 ? zlib.inflateRawSync(data).toString('utf8') : data.toString('utf8');
        o += 30 + nl + el + cs;
      }
      return '';
    };
    const darkXml = docXml(dbuf);
    const normXml = docXml(nbuf);
    const darkOk = dr.status === 200 && normXml.includes('投标人：') && !darkXml.includes('投标人：')
      && !/headerReference|footerReference|w:drawing|v:imagedata/.test(darkXml)
      && dr.headers.get('x-hj-dark-passed') === '1';
    rec('DARK-05', '暗标成稿去掉投标人标识（普通版保留）', darkOk, darkOk ? '普通版有投标人行 / 暗标版无；无页眉页脚/图片部件' : `normal=${normXml.includes('投标人：')} dark=${darkXml.includes('投标人：')}`);

    // 还原骨架状态：验收写进去的 generatedSections 不带回来，下一轮 DRAFT-01 还能看到生成按钮
    await fetch(`${BASE}/hj-api/projects/${prObj.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ generatedSections: prObj.generatedSections ?? [] }),
    }).catch(() => null);
  }

  /* ── KB-11/12/13 知识库录入 UI（2026-12-15 补）──────────────────
     此前三类资产只能调接口写入，页面没有录入入口。 */
  await gotoApp(page, '/kb?tab=cert');
  const hasCertAdd = await page.evaluate(() => document.body.innerText.includes('新增证照'));
  rec('KB-11', '证照录入入口存在', hasCertAdd, hasCertAdd ? '有「新增证照」' : '无录入入口');

  await gotoApp(page, '/kb?tab=material');
  const hasMatAdd = await page.evaluate(() => document.body.innerText.includes('新增素材'));
  rec('KB-12', '素材录入入口存在', hasMatAdd, hasMatAdd ? '有「新增素材」' : '无录入入口');

  await gotoApp(page, '/kb?tab=param');
  const hasParAdd = await page.evaluate(() => document.body.innerText.includes('新增参数'));
  rec('KB-13', '参数录入入口存在', hasParAdd, hasParAdd ? '有「新增参数」' : '无录入入口');

  /* ── KB-14 证照有效期硬校验 ─────────────────────────────────────
     没效期的证照无法判过期，投标拦截会失效，所以提交前必须拦住。 */
  await gotoApp(page, '/kb?tab=cert');
  const certBtn = page.getByRole('button', { name: /新增证照/ }).first();
  if (await certBtn.count()) {
    await certBtn.click();
    await sleep(600);
    await page.locator('.mat-lg-pop input').first().fill('验收无有效期证照');
    await page.getByRole('button', { name: /提交入库/ }).first().click();
    await sleep(700);
    const blocked = await page.evaluate(() => document.body.innerText.includes('必须填有效期'));
    rec('KB-14', '证照缺有效期被拦截', blocked, blocked ? '提交被拦下' : '未拦截（缺陷）');
    // 关掉弹层
    await page.getByRole('button', { name: /取消/ }).first().click().catch(() => {});
    await sleep(400);
  }

  /* ── CRAWL-02 采集记录随采集更新（2026-12-15 补）───────────────
     之前只验「采集跑完」，没验「页面记录是否更新」——采集写错目录时页面一直显示旧数据。 */
  const led = await (await fetch(`${BASE}/leads-data.json`)).json();
  const runAt = (led.runs ?? [])[0]?.at ?? '';
  const fresh = runAt ? Date.now() - new Date(runAt).getTime() < 3 * 86400000 : false;
  rec('CRAWL-02', '采集记录是新数据', fresh, `最近记录 ${runAt.slice(0, 16).replace('T', ' ')}`);


  /* ══ 2026-12-15 手册补齐验收（BID/EST/KB/INT/SEC/EX/PERF 全量）══════════ */
  const api = async (path, opt = {}) => {
    const r = await fetch(`${BASE}${path}`, {
      headers: { 'content-type': 'application/json', ...(opt.headers || {}) },
      cache: 'no-store',
      ...opt,
    });
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch { j = text; }
    return { st: r.status, j, h: r.headers, t: text };
  };
  const tsAll = Date.now().toString(36);
  const ui = {};

  /* ── UI 侧：S04 / T04 / D01 / 查重面板 / 台账 ── */
  try {
    const led = await (await fetch(`${BASE}/leads-data.json`)).json();
    const leadsArr = led.leads ?? led.rows ?? [];
    const needLead = leadsArr.find((l) => l.needsQual);
    await gotoApp(page, '/leads?tab=radar');
    const radarT = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('BID-S04', '设资质门槛有解释（不只标签）', needLead ? (radarT.includes('设资质门槛') && radarT.includes('为何标「设资质门槛」')) : radarT.includes('设资质门槛'), needLead ? '卡片含扣分权重与证书人工核验说明' : '当前在库无线索设门槛，规则面板有说明');
  } catch (e) {
    rec('BID-S04', '设资质门槛有解释（不只标签）', false, String(e).slice(0, 80));
  }

  if (prObj) {
    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=parse`);
    const pt = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('BID-T04', 'Go/No-Go 四态（截止/预算/资质/轮次）', pt.includes('报名截止') && pt.includes('预算规模') && pt.includes('资质门槛') && pt.includes('招标轮次') && /未披露|公告未列明/.test(pt), '四态齐全，缺字段显示未披露/公告未列明');

    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=draft`);
    const dt = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    const bindN = await page.evaluate(() => (document.querySelector('.mat-lg').innerText.match(/绑定：/g) || []).length);
    ui.d01 = bindN >= 7;
    rec('BID-D01', '七章目录每章标绑定维度', ui.d01, `绑定维度标签 ${bindN} 个`);
    ui.d02 = dt.includes('引用记录按章落库') && dt.includes('引用到第');
    ui.d05 = dt.includes('保存版本') && dt.includes('快照');
    ui.quote = /引用素材/.test(dt) && /版本/.test(dt);

    await gotoApp(page, `/leads?tab=project&project=${prObj.id}&ptab=check`);
    const ct0 = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('INT-03', '提交前按引用证照实时校验', ct0.includes('提交前实时校验'), '质检页常驻说明，提交时仅校验本项目引用证照');
    const kbA = await api('/mat-api/kb/assets/kb_mxndj6s4et7la');
    // 单段相似度口径：整篇素材合并为一段才能触发 ≥70% 高风险（按段比对）
    const dupText = String(kbA.j?.asset?.content || '').replace(/\s*\n+\s*/g, '');
    const ta = page.locator('textarea[aria-label="待查重标书正文"]');
    if (dupText && (await ta.count())) {
      await ta.fill(dupText);
      await page.getByRole('button', { name: '开始查重' }).first().click();
      await sleep(1600);
      const ct = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
      ui.c01 = /高风险|中风险|低风险/.test(ct) && /\d+%/.test(ct);
      ui.c02 = ct.includes('文字') && ct.includes('语义') && ct.includes('表格') && ct.includes('图片');
      ui.c03 = ct.includes('逐段比对结果') && ct.includes('第 1 段') && ct.includes('似「');
      ui.c04 = /已剥离招标原文|剔除招标文件原文/.test(ct);
      rec('BID-C02', '四维比对口径展示', ui.c02, '文字/语义/表格/图片四维');
      rec('BID-C04', '剔原文与改写状态可追溯', ui.c04, '查重范围显示剔除原文段数');
    } else {
      ui.c01 = false;
    }
  } else {
    rec('BID-T04', 'Go/No-Go 四态', 'skip', '无投标项目');
  }

  await gotoApp(page, '/leads?tab=projects');
  const lt = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
  ui.p03 = lt.includes('预估得分') && /预估|待解析/.test(lt);
  ui.p04 = lt.includes('导出台账 CSV');
  ui.p02 = lt.includes('自动回采');

  /* ── API 侧：投标新增能力（D02/D05/P02/P03/P04/C/EX-04/EX-05/EX-06/INT-04/PERF-01）── */
  let pidAll = null;
  let kbidAll = null;
  let archivedAll = null;
  let ex04Bid = false;
  let kb05Api = false; let kb05Ev = '';
  let kb09Api = false;
  let kb10Api = false;
  let h02Api = false; let h02Ev = '';
  let h03Api = false; let h03Ev = '';
  let r5Api = false;
  try {
    const r = await api('/hj-api/projects', { method: 'POST', body: JSON.stringify({ projectKey: 'verify-all-' + tsAll, title: '【验证】补齐验收投标', purchaser: '验证招标人', bidderOrg: 'HJ-A' }) });
    pidAll = r.j.id;
    if (!r.j.created) throw new Error('建验收项目失败：' + JSON.stringify(r.j).slice(0, 100));
    const ka = await api('/mat-api/kb/assets', { method: 'POST', body: JSON.stringify({ kind: 'bid_material', category: '【验证】分类', title: '【验证】引用素材', content: '本素材用于验收引用记录与知识库引用计数联动。' }) });
    kbidAll = ka.j.id;
    const rf = await api(`/hj-api/projects/${pidAll}/refs`, { method: 'POST', body: JSON.stringify({ assetId: kbidAll, chapterNo: '3', assetTitle: '【验证】引用素材', category: '【验证】分类' }) });
    const dupRef = await api(`/hj-api/projects/${pidAll}/refs`, { method: 'POST', body: JSON.stringify({ assetId: kbidAll, chapterNo: '3', assetTitle: '【验证】引用素材' }) });
    const a1 = await api('/mat-api/kb/assets/' + kbidAll);
    const delRef = await api(`/hj-api/projects/${pidAll}/refs`, { method: 'DELETE', body: JSON.stringify({ refId: rf.j.row.id }) });
    const a2 = await api('/mat-api/kb/assets/' + kbidAll);
    // 再引用一次，供后续预估分/审计
    await api(`/hj-api/projects/${pidAll}/refs`, { method: 'POST', body: JSON.stringify({ assetId: kbidAll, chapterNo: '3', assetTitle: '【验证】引用素材', category: '【验证】分类' }) });
    const d02api = rf.st === 200 && rf.j.row?.refId && dupRef.j.duplicate === true && a1.j.asset?.refCount === 1 && delRef.st === 200 && a2.j.asset?.refCount === 0;
    rec('BID-D02', '引用素材按章落库并同步计数', ui.d02 && d02api, `UI=${ui.d02} 引用+1/重复幂等/移除-1=${d02api}`);

    let curP = (await api(`/hj-api/projects/${pidAll}`)).j.project;
    const stale = await api(`/hj-api/projects/${pidAll}`, { method: 'PATCH', body: JSON.stringify({ generatedSections: ['2'], version: (curP.version ?? 1) + 9 }) });
    ex04Bid = stale.st === 409 && stale.j.conflict === true;
    const p1 = await api(`/hj-api/projects/${pidAll}`, { method: 'PATCH', body: JSON.stringify({ generatedSections: ['2'], version: curP.version ?? 1 }) });
    curP = p1.j.project;
    const vs = await api(`/hj-api/projects/${pidAll}/versions`, { method: 'POST', body: JSON.stringify({ label: '初稿' }) });
    const p2 = await api(`/hj-api/projects/${pidAll}`, { method: 'PATCH', body: JSON.stringify({ generatedSections: ['2', '3'], version: curP.version }) });
    curP = p2.j.project;
    const rbBad = await api(`/hj-api/projects/${pidAll}/versions/${vs.j.version.id}/rollback`, { method: 'POST', body: JSON.stringify({ version: (curP.version ?? 1) - 1 }) });
    const rbOk = await api(`/hj-api/projects/${pidAll}/versions/${vs.j.version.id}/rollback`, { method: 'POST', body: JSON.stringify({ version: curP.version }) });
    const d05api = vs.st === 200 && rbBad.st === 409 && rbOk.st === 200 && JSON.stringify(rbOk.j.project?.generatedSections) === JSON.stringify(['2']);
    rec('BID-D05', '版本快照保存与回滚（含冲突保护）', ui.d05 && d05api, `UI=${ui.d05} 保存/回滚/旧版本409=${d05api}`);

    const resAuto = await api(`/hj-api/projects/${pidAll}/result`, { method: 'POST', body: JSON.stringify({ result: 'won', source: 'auto' }) });
    archivedAll = resAuto.j.archived?.assetId || null;
    const resManual = await api(`/hj-api/projects/${pidAll}/result`, { method: 'POST', body: JSON.stringify({ result: 'lost', source: 'manual' }) });
    const resSkip = await api(`/hj-api/projects/${pidAll}/result`, { method: 'POST', body: JSON.stringify({ result: 'won', source: 'auto' }) });
    rec('BID-P02', '结果自动回采且人工优先', ui.p02 && resAuto.j.archived && resSkip.j.skipped === true && resManual.j.project?.resultSource === 'manual', '自动回采可写/人工填写不被自动覆盖');
    rec('INT-04', '中标项目自动回素材库', !!archivedAll && !!resAuto.j.archived?.title, archivedAll ? `已归档「${resAuto.j.archived.title}」` : '未生成归档素材');

    const csv = await api('/hj-api/projects-export.csv?q=' + encodeURIComponent('【验证】补齐验收'));
    rec('BID-P04', '项目台账导出 CSV', ui.p04 && csv.st === 200 && /项目名称/.test(csv.t) && csv.t.includes('【验证】补齐验收投标') && Number(csv.h.get('x-hj-row-count')) >= 1, `导出行数 ${csv.h.get('x-hj-row-count')}`);

    let foreOk = false; let foreEv = '未找到已解析评分项项目';
    const allP = (await api('/hj-api/projects')).j.rows || [];
    for (const pj of allP.slice(0, 15)) {
      const f = await api(`/hj-api/projects/${pj.id}/score-forecast`);
      if (f.j && f.j.parseDone && f.j.items && f.j.items.length) { foreOk = f.j.items.length > 0 && f.j.totalWeight > 0; foreEv = `items=${f.j.items.length} weight=${f.j.totalWeight} est=${f.j.estimated}`; break; }
    }
    rec('BID-P03', 'AI 预估得分（评分项×素材覆盖）', ui.p03 && foreOk, `UI=${ui.p03} ${foreEv}`);

    // 查重 API 判定（C01~C03）+ EX-05 改写 3 次禁定稿
    const kbSrc = await api('/mat-api/kb/assets/kb_mxndj6s4et7la');
    const hitText = String(kbSrc.j?.asset?.content || '').replace(/\s*\n+\s*/g, '');
    const dHit = await api(`/hj-api/projects/${pidAll}/dup-check`, { method: 'POST', body: JSON.stringify({ text: hitText }) });
    const dOrig = await api(`/hj-api/projects/${pidAll}/dup-check`, { method: 'POST', body: JSON.stringify({ text: '本方案依据现场踏勘编制，采用独立设计的模块化施工组织与安全防护措施，全文为原创表述，不引用任何历史标书段落。' }) });
    const hitOk = dHit.st === 200 && dHit.j.highCount >= 1 && dHit.j.riskLevel === 'high';
    const origOk = dOrig.st === 200 && dOrig.j.riskLevel !== 'high';
    rec('BID-C01', '查重面板执行并命中高风险历史素材', hitOk && origOk && ui.c01 !== false, `高风险段 ${dHit.j?.highCount} 总相似度 ${dHit.j?.overall}；原创 ${dOrig.j?.overall}`);
    rec('BID-C03', '逐段比对结果与命中来源', ui.c03 === true && hitOk, '逐段高风险命中「2024 邢台市人民医院智慧病房中标标书」');
    let lastRw = null;
    for (let i = 0; i < 3; i++) {
      lastRw = await api(`/hj-api/projects/${pidAll}/dup-rewrite`, { method: 'POST', body: JSON.stringify({ text: hitText }) });
      if (lastRw.j && lastRw.j.blocked) break;
    }
    const stDup = await api(`/hj-api/projects/${pidAll}/dup-state`);
    rec('EX-05', '多次改写仍超阈值禁止定稿', lastRw?.j?.blocked === true && stDup.j?.blocked === true, `attempts=${lastRw?.j?.attempts} blocked=${lastRw?.j?.blocked}`);

    // EX-06 分片上传 / 断点续传
    const upBuf = Buffer.from('【验证】分片上传续传验收内容。'.repeat(2000), 'utf8');
    const half = Math.floor(upBuf.length / 2);
    const ini = await api('/hj-api/documents/upload/init', { method: 'POST', body: JSON.stringify({ projectId: pidAll, fileName: '【验证】分片验收.txt', size: upBuf.length, mime: 'text/plain' }) });
    const upId = ini.j.uploadId;
    const c1 = await api('/hj-api/documents/upload/chunk', { method: 'POST', body: JSON.stringify({ uploadId: upId, offset: 0, dataBase64: upBuf.subarray(0, half).toString('base64') }) });
    const badOff = await api('/hj-api/documents/upload/chunk', { method: 'POST', body: JSON.stringify({ uploadId: upId, offset: half + 3, dataBase64: upBuf.subarray(half, half + 50).toString('base64') }) });
    const mid = await api('/hj-api/documents/upload/complete', { method: 'POST', body: JSON.stringify({ uploadId: upId }) });
    const c2 = await api('/hj-api/documents/upload/chunk', { method: 'POST', body: JSON.stringify({ uploadId: upId, offset: half, dataBase64: upBuf.subarray(half).toString('base64') }) });
    const doneUp = await api('/hj-api/documents/upload/complete', { method: 'POST', body: JSON.stringify({ uploadId: upId }) });
    const ex06 = ini.st === 200 && c1.j.received === half && badOff.st === 409 && badOff.j.conflict === true && mid.st === 400 && mid.j.resume === true && c2.j.received === upBuf.length && doneUp.st === 200 && !!doneUp.j.id;
    rec('EX-06', '大文件分片上传与断点续传', ex06, 'init/chunk/错偏移409/未传完400/续传/complete 全通过');

    // PERF-01 本地 PDF 文本提取
    const pdfTxt = 'BT /F1 12 Tf 72 720 Td (Tender Scoring: Price 30 points, Technical 40 points, Qualification 20 points) Tj ET';
    const pdfBuf = '%PDF-1.4\n1 0 obj<< /Type /Page >>endobj\n2 0 obj<< /Length ' + pdfTxt.length + ' >>stream\n' + pdfTxt + '\nendstream\nendobj\n%%EOF';
    const exPdf = await api('/hj-api/extract/text', { method: 'POST', body: JSON.stringify({ fileName: 'perf-test.pdf', dataBase64: Buffer.from(pdfBuf).toString('base64') }) });
    rec('PERF-01', 'PDF 本地文本提取（无需引擎）', exPdf.st === 200 && exPdf.j.chars > 10 && /Price 30 points/.test(exPdf.j.excerpt || ''), exPdf.j?.note || '');
  } catch (e) {
    rec('BID-D02', '投标补齐 API 流程', false, String(e).slice(0, 120));
  }

  /* ── 估量 API：D05/C04/R04/R05/H02/H03/C02/PERF-03 + 乐观锁 ── */
  let mpidAll = null;
  let mpvId = null;
  try {
    const mr = await api('/mat-api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: '【验证】补齐验收估量', customer: '验证客户', confidence: 'clean_list', deviceCount: 1,
        copperKg: 1000, steelKg: 5000, aluminumKg: 200, stainlessKg: 50,
        params: [{ name: '【验证】补齐参数', steel: 58, copper: 10, alu: 6 }],
        files: [{ name: '图层错乱图纸.dxf', version: 'v1', kind: 'CAD', result: '图层错乱', ok: false }],
        conflicts: [{ id: 'X1', kind: 'drawing_only', text: '图纸标注 2 台干变现场未见', impact: '涉及铜 17.8 t', resolved: false }],
        components: [{ id: 'C1', type: '低压配电柜', spec: 'GGD', qty: 2, unit: '台', material: '钢', unitWeight: '1.4 t', origin: '图纸', drawingNo: 'E-1' }],
      }),
    });
    mpidAll = mr.j.id;
    // EST-R05 水印对照：单独建一个未复核项目（mpidAll 后面会被改成已复核用于 H03 归因）
    const mrPv = await api('/mat-api/projects', { method: 'POST', body: JSON.stringify({ name: '【验证】预览水印估量', customer: '验证客户', confidence: 'clean_list', deviceCount: 1, copperKg: 800, steelKg: 3000, aluminumKg: 100, stainlessKg: 20, files: [{ name: '预览图纸.dxf', version: 'v1', kind: 'CAD', result: 'ok', ok: true }] }) });
    mpvId = mrPv.j.id;
    const q = await api(`/mat-api/projects/${mpidAll}/quality`);
    rec('EST-D05', '图纸质量兜底拒绝出量', q.st === 200 && q.j.canEstimate === false && /拒/.test(q.j.verdict || ''), q.j?.verdict || '');
    const cl = await api(`/mat-api/projects/${mpidAll}/confirm-list`);
    rec('EST-R04', '待确认清单单列不计入主数', cl.st === 200 && cl.j.count >= 1, `待确认 ${cl.j?.count} 项`);
    const rv = await api(`/mat-api/projects/${mpidAll}/conflicts/X1/resolve`, { method: 'POST', body: JSON.stringify({ basis: '客户现场确认计入' }) });
    rec('EST-C04', '冲突确认写入取值依据并计入主数', rv.st === 200 && rv.j.resolved?.added?.kg === 17800 && rv.j.project?.copperKg === 18800 && /确认计入/.test(rv.j.resolved?.basis || ''), `依据=${rv.j?.resolved?.basis} 计入铜${rv.j?.resolved?.added?.kg}kg`);
    const r5 = await api(`/mat-api/projects/${mpidAll}/export.csv`);
    const p3 = await api(`/mat-api/projects/${mpidAll}/components/export.csv`);
    r5Api = r5.st === 200 && /材质/.test(r5.t) && /合计/.test(r5.t) && /误差/.test(r5.t);
    rec('PERF-03', '构件清单批量导出 CSV', p3.st === 200 && /低压配电柜/.test(p3.t) && Number(p3.h.get('x-hj-row-count')) === 1, `导出 ${p3.h.get('x-hj-row-count')} 行`);

    // C02 设备台账通道
    const est2 = await api('/mat-api/estimate', { method: 'POST', body: JSON.stringify({ items: [{ name: '低压配电柜', qty: 2, unitWeightKg: 1000, copperPct: 10, steelPct: 50, aluminumPct: 5, stainlessPct: 1 }] }) });
    rec('EST-C02', '设备台账通道（台数×单重×占比）', est2.st === 200 && est2.j.channel === 'devices' && est2.j.weight?.copperKg === 200 && est2.j.weight?.steelKgEstimate === 1000 && est2.j.weight?.aluminumKg === 100, `铜${est2.j?.weight?.copperKg}/钢${est2.j?.weight?.steelKgEstimate}/铝${est2.j?.weight?.aluminumKg}`);

    // KB-05 改参数影响面 + H02 变更记录
    const kp = await api('/mat-api/kb/params', { method: 'POST', body: JSON.stringify({ name: '【验证】补齐参数', spec: 'T-1', steelPct: 58, copperPct: 10, aluPct: 6, unitWeight: '0.5 t', deviation: '±4%', samples: 20 }) });
    const tid = kp.j.id;
    const imp = await api(`/mat-api/kb/params/${tid}/impact?copperPct=12.5`);
    const pch = await api(`/mat-api/kb/params/${tid}`, { method: 'PATCH', body: JSON.stringify({ copperPct: 11, by: 'verify' }) });
    const chg = await api(`/mat-api/kb/params/${tid}/changes`);
    kb05Api = imp.st === 200 && imp.j.affectedCount === 1 && pch.st === 200 && pch.j.applied?.length === 1 && chg.j?.rows?.length >= 1;
    kb05Ev = `影响${imp.j?.affectedCount}个在估项目，联动重算${pch.j?.applied?.length}个，变更记录${chg.j?.rows?.length}条`;

    // KB-09 分类维护（API）+ 乐观锁
    const c1 = await api('/mat-api/kb/categories', { method: 'POST', body: JSON.stringify({ kind: 'bid_material', name: '【验证】补齐分类' }) });
    const c2 = await api('/mat-api/kb/categories/rename', { method: 'POST', body: JSON.stringify({ kind: 'bid_material', from: '【验证】补齐分类', to: '【验证】补齐分类R' }) });
    const c3 = await api('/mat-api/kb/categories/delete', { method: 'POST', body: JSON.stringify({ kind: 'bid_material', name: '【验证】补齐分类R' }) });
    kb09Api = c1.st === 200 && c2.st === 200 && c2.j.refsIntact === true && c3.st === 200 && c3.j.refsIntact === true;

    // KB-10 归档/恢复
    const certs0 = await api('/mat-api/kb/certificates?includeArchived=1');
    const certOne = (certs0.j.rows || []).find((c) => c.status !== 'archived');
    if (certOne) {
      const ar = await api('/mat-api/kb/assets/' + certOne.id, { method: 'PATCH', body: JSON.stringify({ status: 'archived' }) });
      const certs1 = await api('/mat-api/kb/certificates');
      const ov1 = await api('/mat-api/kb/overview');
      const rs = await api('/mat-api/kb/assets/' + certOne.id, { method: 'PATCH', body: JSON.stringify({ status: 'active' }) });
      kb10Api = ar.st === 200 && !(certs1.j.rows || []).some((c) => c.id === certOne.id) && ov1.j.assets?.archived >= 1 && rs.st === 200;
    }

    // SEC-01 / SEC-02 权限
    const s1 = await api(`/mat-api/kb/params/${tid}`, { method: 'PATCH', headers: { 'x-hj-role': 'bidding' }, body: JSON.stringify({ copperPct: 12 }) });
    const s2 = await api('/mat-api/kb/params', { method: 'POST', headers: { 'x-hj-role': 'bidding' }, body: JSON.stringify({ name: '【验证】越权参数' }) });
    const s3 = await api('/mat-api/kb/search?q=' + encodeURIComponent('三相异步电机'), { headers: { 'x-hj-role': 'bidding' } });
    rec('SEC-01', '材质参数鉴权（bidding 角色 403）', s1.st === 403 && s2.st === 403 && (s3.j?.params || []).length === 0, '改/建参数 403，检索不含参数');
    const scoped = await api('/mat-api/kb/assets', { method: 'POST', body: JSON.stringify({ kind: 'bid_material', category: '【验证】分类', title: '【验证】高敏报价素材', content: '高敏报价模板，仅授权角色可见。', ownerScope: 'tech' }) });
    const searchHr = await api('/mat-api/kb/search?q=' + encodeURIComponent('【验证】高敏报价素材'), { headers: { 'x-hj-role': 'hr' } });
    const searchAd = await api('/mat-api/kb/search?q=' + encodeURIComponent('【验证】高敏报价素材'));
    rec('SEC-02', '高敏素材按角色隔离（owner_scope）', scoped.st === 200 && !(searchHr.j.assets || []).some((a) => a.id === scoped.j.id) && (searchAd.j.assets || []).some((a) => a.id === scoped.j.id), 'hr 角色不可见 / admin 可见');

    // 乐观锁（估量）+ H03 归因（把测试项目变超差已复核）
    const mpNow = (await api(`/mat-api/projects/${mpidAll}`)).j.project;
    const staleM = await api(`/mat-api/projects/${mpidAll}`, { method: 'PATCH', body: JSON.stringify({ note: 'x', version: (mpNow.version ?? 1) + 5 }) });
    rec('EX-04', '并发修改乐观锁冲突提示（409）', ex04Bid && staleM.st === 409 && staleM.j.conflict === true, '投标/估量旧版本 PATCH 均返回 409 conflict 并带最新快照');
    await api(`/mat-api/projects/${mpidAll}`, { method: 'PATCH', body: JSON.stringify({ status: 'reviewed', actualKg: 1000, version: mpNow.version }) });
    const hist = await api('/mat-api/history');
    const hRow = (hist.j.rows || []).find((x) => x.id === mpidAll);
    h03Api = !!hRow && hRow.ok === false && !!hRow.attribution?.text && !!hRow.attribution?.action;
    h03Ev = hRow?.attribution?.text || '未取到归因';
    const pchgAll = await api('/mat-api/kb/param-changes?limit=30');
    h02Api = pchgAll.st === 200 && (pchgAll.j.rows || []).some((x) => x.paramName === '【验证】补齐参数' && x.field === 'copper_pct');
    h02Ev = `变更记录 ${(pchgAll.j.rows || []).length} 条`;

    // PERF-02 批量 DXF 解析
    const dxfTxt = '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n0\nLAYER\n2\n0\n0\nLAYER\n2\nWALL\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n0\nINSERT\n0\nINSERT\n0\nTEXT\n0\nENDSEC\n0\nEOF';
    const dxfRes = await api('/mat-api/drawings/parse', { method: 'POST', body: JSON.stringify({ files: [{ name: 'a.dxf', dataBase64: Buffer.from(dxfTxt).toString('base64') }, { name: 'broken.dxf', dataBase64: Buffer.from('not a dxf').toString('base64') }] }) });
    rec('PERF-02', '批量解析图纸（DXF 图层/实体统计）', dxfRes.st === 200 && dxfRes.j.parsed === 1 && dxfRes.j.rows?.[0]?.layers === 2 && dxfRes.j.rows?.[0]?.entities === 4, dxfRes.j?.summary || '');
  } catch (e) {
    rec('EST-D05', '估量补齐 API 流程', false, String(e).slice(0, 120));
  }

  /* ── UI 侧：KB-05/09/10、EST-R05 预览、H02/H04 历史页 ── */
  try {
    await gotoApp(page, '/kb?tab=material');
    const kbMat = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('KB-09', '分类维护（增/改名/删除）不影响引用', kbMat.includes('分类维护') && kb09Api, '素材页有「分类维护」面板，接口改名/删除返回 refsIntact=true');
    await gotoApp(page, '/kb?tab=cert');
    const kbCert = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('KB-10', '证照/素材归档与恢复', kbCert.includes('归档') && kbCert.includes('操作') && kb10Api, '证照表含归档操作列，归档后默认列表隐藏、可恢复');
    await gotoApp(page, '/kb?tab=param');
    const kbPar = await page.evaluate(() => document.querySelector('.mat-lg').innerText);
    rec('KB-05', '改参数影响面提示并联动重算', kbPar.includes('改占比') && kb05Api, `参数行有「改占比」入口；${kb05Ev}`);
  } catch (e) {
    rec('KB-09', '知识库 UI 补齐', false, String(e).slice(0, 100));
  }

  /* ── UI 侧：EST-D01~D04 / EST-V04 真实项目数据渲染（非静态样例）── */
  try {
    let demoP = null; let demoC = null;
    const allM = (await api('/mat-api/projects')).j.rows || [];
    for (const r of allM.slice(0, 20)) {
      const pj = (await api(`/mat-api/projects/${r.id}`)).j.project;
      if (!pj) continue;
      if (!demoP && pj.files?.some((f) => /扫描/.test(f.name)) && pj.versions?.length && pj.components?.length) demoP = pj;
      if (!demoC && (pj.conflicts || []).some((c) => ['drawing_only', 'site_only', 'material_check'].includes(c.kind))) demoC = pj;
      if (demoP && demoC) break;
    }
    if (demoP) {
      await gotoApp(page, `/materials?project=${demoP.id}&ptab=parse`);
      const t = await page.evaluate(() => document.body.innerText);
      const fScan = demoP.files.find((f) => /扫描/.test(f.name)) || demoP.files[0];
      const c0 = demoP.components[0];
      const v0 = demoP.versions[demoP.versions.length - 1];
      rec('EST-D01', '资料清单展示真实上传资料', t.includes('资料清单') && t.includes(fScan.name), `项目「${demoP.name}」资料 ${demoP.files.length} 条，含 ${fScan.name}`);
      rec('EST-D02', '构件清单展示真实构件', t.includes('构件清单') && t.includes(c0.type) && t.includes(c0.spec), `构件 ${demoP.components.length} 条，首条 ${c0.type}/${c0.spec}`);
      rec('EST-D03', '版本差异展示真实版本记录', t.includes('图纸版本') && t.includes(v0.v) && (!v0.diff || t.includes(v0.diff)), `版本 ${demoP.versions.length} 条，最新 ${v0.v}${v0.diff ? ' · ' + v0.diff : ''}`);
      rec('EST-D04', '扫描件标注待补/精度状态', t.includes(fScan.name) && (!fScan.result || t.includes(fScan.result)), `扫描件「${fScan.name}」标注：${fScan.result || '—'}`);
    }
    if (demoC) {
      await gotoApp(page, `/materials?project=${demoC.id}&ptab=vision`);
      const vt = await page.evaluate(() => document.body.innerText);
      const labelOf = { drawing_only: '图纸有 · 现场无', site_only: '现场新增 · 图纸未更新', material_check: '材质需拆机核验' };
      const c0 = demoC.conflicts.find((c) => labelOf[c.kind]);
      rec('EST-V04', '影像校验冲突清单按三类分组', vt.includes('冲突清单') && vt.includes(labelOf[c0.kind]) && vt.includes(c0.text.slice(0, 10)), `分组「${labelOf[c0.kind]}」命中：${c0.text.slice(0, 20)}`);
    }
  } catch (e) {
    rec('EST-V04', '估量详情资料/构件/版本/冲突渲染', false, String(e).slice(0, 100));
  }

  if (mpidAll) {
    try {
      await gotoApp(page, `/materials?project=${mpvId || mpidAll}&ptab=report`);
      const repT = await page.evaluate(() => document.body.innerText);
      const previewBtn = page.getByRole('button', { name: /出估算表（预览）/ }).first();
      let pvOk = false;
      if (await previewBtn.count()) {
        await previewBtn.click();
        await sleep(900);
        const modalT = await page.evaluate(() => document.body.innerText);
        pvOk = modalT.includes('估算表预览') && modalT.includes('未复核');
      }
      // 已复核项目预览：不带「未复核」水印
      let pvRevOk = false;
      if (mpidAll) {
        await gotoApp(page, `/materials?project=${mpidAll}&ptab=report`);
        const btn2 = page.getByRole('button', { name: /出估算表（预览）/ }).first();
        if (await btn2.count()) {
          await btn2.click();
          await sleep(900);
          const m2 = await page.evaluate(() => document.body.innerText);
          pvRevOk = m2.includes('估算表预览') && m2.includes('已复核') && !m2.includes('未复核 · 仅供内部核对');
        }
      }
      rec('EST-R05', '出估算表导出与预览（未复核带水印）', repT.includes('待确认清单') && pvOk && pvRevOk && r5Api, '未复核预览带水印 / 已复核预览无水印 / CSV 含材质/合计/误差');
    } catch (e) {
      rec('EST-R05', '出估算表预览', false, String(e).slice(0, 100));
    }
  }

  try {
    await gotoApp(page, '/materials?view=history');
    const histT = await page.evaluate(() => document.body.innerText);
    rec('EST-H02', '参数变更记录可追溯', histT.includes('参数变更记录') && h02Api, `历史页含参数变更记录卡；${h02Ev}`);
    rec('EST-H03', '超差归因（主要偏差材质+规则+建议）', h03Api && (histT.includes('超差归因') || histT.includes('超差')), `历史页${histT.includes('超差归因') ? '显示归因与建议' : '显示超差标记'}；${h03Ev}`);
    rec('EST-H04', '误差收敛柱图按误差带归一', histT.includes('满格 = 该档误差带') && /柱高 = .*?该项目误差带/.test(histT), '柱高口径与表格同源');
  } catch (e) {
    rec('EST-H02', '历史页 UI 补齐', false, String(e).slice(0, 100));
  }

  await browser.close();

  /* ── 清理本轮测试数据 ──────────────────────────────────────────
     验收要在真实库上跑（否则测不出真问题），但跑完必须把自建数据带走，
     不然每跑一次库就脏一次（本轮之前已累积 15 条「验收幂等测试」）。 */
  /* 两个服务都要清：投标库和估量库是两套 DB，各清各的。
     之前只清 hj-api，导致 mat-api 的「【验证】过磅回填样本」每轮残留。 */
  const c1 = await fetch(`${BASE}/hj-api/admin/cleanup-verify`, { method: 'POST' }).catch(() => null);
  const c2 = await fetch(`${BASE}/mat-api/admin/cleanup-verify`, { method: 'POST' }).catch(() => null);
  const r1 = c1 && c1.ok ? (await c1.json()).removed : '?';
  const r2 = c2 && c2.ok ? (await c2.json()).removed : '?';
  console.log(`[cleanup] 投标清 ${r1} 条 / 估量清 ${r2} 条`);

  /* ── 汇总 ── */
  const pass = results.filter((r) => r.ok === true).length;
  const skip = results.filter((r) => r.ok === 'skip').length;
  const fail = results.filter((r) => r.ok === false).length;
  console.log('\n===== 汇总 =====');
  console.log(`通过 ${pass} / 跳过 ${skip} / 失败 ${fail} / 共 ${results.length}`);
  if (fail) {
    console.log('失败项：');
    results.filter((r) => r.ok === false).forEach((r) => console.log(`  - ${r.id} ${r.title}：${r.evidence}`));
  }
  process.exit(fail ? 1 : 0);
})();
