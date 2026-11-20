# 企业工作台 · 前端实现规范（AI 组件参考）v1.2

> v1.2 修订（2026-09-15）：同步主色换血 **teal 绿 → 智谱蓝 `#134cff`** 与圆角阶梯 **Arco(2/6/8/12) → 智谱(4/8/12/16)**。
> 语义命名骨架显式标注来源（Semi Design）。本文件所有色值已与 `tokens.css` v0.4 + `silent.css` v2.1 逐项核对。

> 配套文档：`UI-SPEC.md`（叙述版，含全部规则与推导）。本文件是它的**机器/AI 速查版**——
> 当你要新写一个页面或组件时，照这里的「结构 + 令牌 + JS 钩子」直接抄，不需要回头读规范正文。
> 凡本文件与 `UI-SPEC.md` 冲突，以 `UI-SPEC.md` 为准；凡二者与线上站冲突，以**线上站**为准。

---

## 0. 给 AI 的实现须知（必读，违反即返工）

1. **事实来源三件套**：`tokens.css`（令牌真值）+ `UI-SPEC.md`（规则）+ 线上站 `https://101.43.152.61/test/#apps`（唯一审美基准）。改样式前先只读扒线上真实 CSS 量精确值，**禁止凭感觉发明风格**。
2. **只改本地，不动线上 `/test/`**。本地工作区 `D:\note\企业工作台UI三版\redesign\`。
3. **信息不许裁**：二级导航 / 分组 / 每列每行都要在。
4. **界面不许自我说明**（UI-SPEC §8.6）：页面上不许出现「占位 / 待接入 / 示例 / 尚未接入 / 这是演示」这类词；空状态写「为什么没有 + 下一步」，不写「暂无数据」；指标不许留 `—`。
5. **样式表加载顺序（硬约束）**：`tokens → components → demo → v2 → interact → silent`。`silent.css` 是皮肤覆盖层，**必须最后加载**，否则盖不住新层。
6. **令牌唯一来源**：所有颜色/间距/圆角/字号来自 `tokens.css(:root)` + `silent.css`（覆盖层）。**页面内禁止硬编码 hex**；改一处 token 前先 grep 全部引用点，逐个判定该不该跟着变（浅底带色相会牵连一片）。
7. **渲染与行为分离**：`render*()` 保持纯函数（数据 → HTML 串），交互全部走 `interact.js` 事件委托。不要为某个交互去改 `render*`。

---

## 1. 设计令牌（精确值，直接抄）

> 下面给出的是**最终生效值**（`tokens.css` 基础值被 `silent.css` 覆盖后的结果）。新代码一律用 `var(--x)`，不要写死。

### 1.1 颜色

> 2026-09-15 换色：主色由 teal 绿改为**智谱蓝 `#134cff`**（bigmodel.cn 线上 CSS 实测，证据链见 `tokens.css` 文件头）。
> 本版最大的简化：`#134cff` **一档就达标**（白字 5.99:1 / 蓝字压白底 5.99:1），
> 所以绿版那个「鲜色 logo + 深色字」的两档拆分**整个消失**，`--brand` 与 `--accent` 现在同值。

| 用途 | 令牌 | 值 | 备注 |
|---|---|---|---|
| 品牌主色（logo/图标/图表/实心块/链接） | `--brand` | `#134cff` | 智谱蓝，白底 5.99:1 **一档通吃** |
| 唯一强调色 | `--accent` | `#134cff` | = `--brand`（同值；保留两个变量名是防回归，不是漏改） |
| 文字专用别名 | `--accent-ink` | `#134cff` | 与 `--accent` 同值；出现它说明「这处是文字，改色要重算对比度」 |
| 选中浅底（主导航/二级导航） | `--nav-active-bg` | `#EAF2FF` | 白侧栏上差约 4.7 L\*，配蓝字 + 600 字重一眼可辨 |
| 强调色浅底 | `--accent-soft` | `#EAF2FF` | 同 `--nav-active-bg` |
| 实心块上的前景 | `--on-accent` | `#FFFFFF` | 白 on `#134cff` = 5.99:1 |
| 悬停态 | `--accent-hover` | `#406eff` | **变亮**（智谱原值，与 Arco 的「变深」相反） |
| 按下态 | `--accent-active` | `#0035e5` | 按下变深 |
| 品牌渐变第二色 | `--brand-2` | `#8337ff` | 蓝→紫（`356deg`），仅用于渐变与图表系列 |
| 成功 | `--success` | `#67C23A` | 状态色，只用于数字/小徽标，不与主色相邻 |
| 警告 | `--warning` | `#E6A23C` | |
| 危险 | `--danger` | `#F56C6C` | |
| 链接 | `--link` | `var(--brand)` | `#134cff` 压白底 5.99:1 达标，**不再需要单独取深档** |

**文本阶**（silent 覆盖值，取自 Attio `black-*` 原值，比原值整体上移解决「沉重」）：
`--text-1:#1C1D1F`(标题) · `--text-2:#383E47`(正文) · `--text-3:#505967`(次要) · `--text-4:#6F7988`(辅助) · `--text-5:#8F99A8`(占位) · `--text-6:#A4ADBA`(禁用)

**表面阶**（Attio `white-*` 原值）：`--bg:#F3F4F6`(页底) · `--surface:#FFFFFF`(卡片) · `--surface-2:#EDEFF3`(次面/输入底) · `--surface-3:#E4E7EC`(三级面/侧栏选中/行 hover) · `--surface-4:#CAD0D9`(禁用底)

**边框阶**：`--border-1:#E4E7EC`(细线) · `--border-2:#DEE2E7`(常规) · `--border-3:#CAD0D9`(强调) · `--border-4:#8F99A8`(强)

**灰阶（应用中心分组身份，承载「第几组」信息）**：`--tone-1:#BCC2CB` … `--tone-6:#F2F3F5`（相邻档 CIE L\* 差稳定 3.2–3.6）

**语义命名骨架**（来源：Semi Design / `@douyinfe/semi-ui`，抖音前端团队）：
`--text-N` 标题→禁用、`--surface-N` 页底→禁用底、`--border-N` 细线→强 —— 这套「**按用途命名**」（而非 Arco 的 `neutral-8` 按色阶命名）取自 Semi。
好处是新增页面时不用「翻译」：要"正文色"就直接用 `--text-2`，不必先想「neutral-8 该用在哪」。

### 1.2 间距 / 圆角 / 字号
- **间距 4px 基数**：`--space-1..8` = 4/8/12/16/20/24/28/32。
- **层级令牌**（页 > 段 > 卡 > 卡内，禁止逐处拍脑袋）：
  `--gap-page:32px`(区块间) · `--gap-block:20px`(区块内) · `--gap-card:16px`(卡间) · `--gap-sec:14px`(段内标题→内容) · `--pad-card-y:20px` · `--pad-card-x:24px` · `--pad-page:32px`(内容区四边留白，与主导航不贴) · `--lh-base:1.65`(中文正文)。
- **圆角阶梯（2026-09-15 改采智谱阶梯，禁止阶梯外取值）**：`--radius-sm:4px` · `--radius/--radius-md:8px`（按钮 / 输入框默认）· `--radius-lg:12px`（卡片）· `--radius-xl:16px`（弹窗 / 大容器）· `--radius-full:9999px`。上一版是 Arco 阶梯（2/6/6/8/12），默认 6 偏「方」；智谱默认 8、卡片 12，整体更柔。
- **字号**：11/12/13/14/15/16/18/20/22/24（正文 14，页头 22，指标数字 24，段标题 13 semibold）。字重 400/500/600/700。
- **字体**：`--font-family:"Noto Sans SC Variable","HarmonyOS Sans SC","PingFang SC",…`（自托管优先，解决雅黑只有 2 档字重导致「死重」）。
- **图标**：Lucide，24×24 网格 / stroke 2 / round 端点；描边只在 `.app svg` 设一次。尺寸 `--icon-size-sm:16px`(行内) / `--icon-size:17px`(导航/列表) / `--icon-size-lg:20px`(应用卡)。

### 1.3 浮层令牌
`--scrim:rgba(15,23,42,.34)`(唯一遮罩色) · `--drawer-w:520px`(详情) / `--drawer-w-wide:720px`(表单) · `--z-drawer:80` · `--z-modal:90` · `--z-toast:100`。
阴影转冷调：`--shadow-card:0 1px 2px rgba(0,22,62,.06),0 4px 12px rgba(0,22,62,.04)`；hover 加一层。

---

## 2. 组件参考（结构 + 令牌 + JS + 红线）

每个组件给：**用途 · 结构（可直接抄）· 用到的令牌 · JS 钩子 · 红线**。

### 2.1 按钮 `.wb-btn`
```html
<button class="wb-btn wb-btn-primary wb-btn-sm" onclick="act('导出','export')">导出</button>
<button class="wb-btn wb-btn-secondary wb-btn-sm" onclick="act('次选','alt')">次选</button>
<button class="wb-btn wb-btn-outline">次选(中性)</button>
<button class="wb-btn wb-btn-text">文字按钮(可带色)</button>
```
- 尺寸后缀：`wb-btn-sm`(小) / 默认。种类：`primary`(实心，唯一强调色) / `secondary` / `outline`(中性，不与 primary 同色) / `text`。
- 令牌：primary 用 `--accent`/`--on-accent`；outline/secondary 走中性 `--text-2`/`--border-2`。
- **红线**：① **一屏只一个 `primary` 实心按钮**（归属规则见 §4）；② 次要动作绝不用强调色，否则「没有主按钮」；③ 主按钮走 **`--accent` 实色**，不用渐变不用光晕（营销感来源）；④ 危险操作用 `kind:'danger'` 走二次确认，不裸调。

### 2.2 卡片（去边框，只留冷影）
容器类：`.v2-dec`(决策) `.v2-ph`(页头) `.v2-att`(归因) `.v2-panel`(通用) `.v2-wo`(工单) `.wb-card` `.wb-app-tile`。
- **红线**：全部 `border-color:transparent`，分层靠 `--shadow-card`；hover 只加深阴影不显边框。不要给卡片加 1px 边框（「卡片海洋」来源）。
- 卡片内边距统一 `--pad-card-y/x`(20/24)，保证所有卡片文字左缘成一条线。

### 2.3 表格 `.wb-table`
```html
<div class="v2-scroll"><table class="wb-table">
  <thead><tr><th>工单号</th><th>产品</th><th>状态</th></tr></thead>
  <tbody>
    <tr><td>WO-2409-0118</td><td>礼盒</td><td>待排产</td></tr>
  </tbody>
</table></div>
```
- 令牌：th 用 `--text-4` + `border-bottom:1px --border-2`；斑马纹 `tbody tr:nth-child(even)` 用 `--surface-2`；hover 用 `--surface-3`（**不**用 accent-soft）。
- **红线**：用斑马纹替代通体网格线；`td` 边框透明。表格主体 `.wb-table` 的 `<tr>` 默认纯展示不可点；要可点用 `--scrim` 抽屉或 `onclick="act(...,'wo')"`。

### 2.4 页头状态带 `.v2-ph`（四段模板第①段）
```html
<div class="v2-ph">
  <div class="v2-ph-top"><div class="v2-eyebrow">MES · 生产计划</div></div>
  <div class="v2-ph-head"><h2>本周排产 86%，3 条工单卡料</h2>
    <div class="v2-ph-acts"><span class="v2-ph-stamp"></span>
      <button class="wb-btn wb-btn-primary wb-btn-sm" onclick="act('新建工单','new')">新建工单</button></div></div>
  <p class="v2-ph-line">较上周 <b>+4pp</b>，主因 B 线模具到位；<b>卡料</b>集中在烫金工序。</p>
  <div class="v2-metrics">/* 见下方指标 */</div>
</div>
```
- 指标 `.v2-metric`（m=[标签,值,单位,基准,语气]）：
```html
<div class="v2-metric"><i>排产率</i><b>86%</b><em>▲4pp 周环比</em></div>
```
 令牌：h2 22px(`--v2-ph h2`)、指标数字 24px semibold、line 13px `--text-3`、em 用 `--text-1` **不加色**（禁止数字一律上色 —— 一屏全是彩色数字 = 没有一个数字重要）。
- **红线**：状态带必须是一句话结论 + 带基准的环比指标带；不许留 `—`。

### 2.5 段标题 `.v2-sec`
```html
<div class="v2-sec"><h3>需要你决定</h3><span class="hint">2 项 · 今日截止 1 项</span></div>
```
- 令牌：h3 13px semibold `--text-2`；底部 `1px --border-1`；序号 `.n` 中性 `--text-4` 无底色（曾误上强调色，已压回）。

### 2.6 决策卡 `.v2-dec`（四段第②段，双列）
```html
<section>
  <div class="v2-sec"><h3>需要你决定</h3></div>
  <div class="v2-decs">  <!-- 双列 grid；单卡会空掉半屏，每模块必须 ≥2 张 -->
    <div class="v2-dec">
      <div class="v2-dec-h"><span class="v2-flag hi">高优先</span><b>烫金工序 3 工单卡料</b></div>
      <div class="v2-dec-meta"><span>期限 <b>今日 18:00</b></span><span>影响 <b>5 工位</b></span></div>
      <div class="v2-advice"><span class="sp">✦</span><span>建议插单至 A 线夜班，概率 80% 当日消化</span></div>
      <div class="v2-dec-acts">
        <button class="wb-btn wb-btn-primary wb-btn-sm" onclick="act('批准插单','decide')">批准插单</button>
        <button class="wb-btn wb-btn-text wb-btn-sm" onclick="act('维持现状','alt')">维持现状</button>
      </div>
    </div>
    <!-- 第二张… -->
  </div>
</section>
```
- 令牌：`.v2-flag.hi` 高优先 / `.mid` 需跟进；建议块 `.v2-advice` 中性 `--surface-2`（**不**上强调色，避免一屏多色）；主按钮 `lv==='hi'` 用 primary，否则 secondary。
- **红线**：① 每模块必须有 **2 张**决策卡（`.v2-decs` 双列，单卡空半屏）；② 卡内含「优先级 + 期限 + 元数据 + 带代价/概率的建议 + 操作」；③ `decide` 走二次确认（含后果正文），`alt` 不改数据只给提示。

### 2.7 归因条 `.v2-att`（四段第③段）
```html
<div class="v2-atts">
  <div class="v2-att"><span class="v2-att-ic t-info">图标</span>
    <span class="v2-att-b"><b>卡料集中在烫金</b><span>12 单占 70%</span></span></div>
</div>
```
- 结构：现象 → 根因 → 建议动作。令牌：`.v2-att-ic.t-info` 中性 `--surface-3`/`--text-3`（danger/warning 保留状态色）；底部「建议动作」块 `.v2-att-b .act` **中性**（曾误上强调色，已压回）。
- **红线**：归因条是「解释为什么」，不承载操作主路径；建议动作块保持中性灰。

### 2.8 时间轴 `.v2-tl`（四段第④段）
```html
<div class="v2-tl">
  <div class="v2-tl-i"><time>09-12 14:20</time><span class="dot"><i></i></span>
    <div class="v2-tl-c"><b>AI 建议插单</b><p>基于 B 线负荷预测…</p>
      <button class="v2-link" onclick="act('查看依据','alt')">查看依据 →</button></div></div>
</div>
```
- 令牌：`.v2-link` 走 `--accent-ink`；时间轴是「主体 + AI 轨迹」，放页面底部。

### 2.9 标签 / 链接
```html
<span class="wb-tag wb-tag-success">已排产</span>   <!-- 状态色才带色，否则中性 -->
<span class="as-link" onclick="act('客户XX','alt')">客户XX</span>
```
- **红线**：标签默认中性（`--text-3`/`--surface-3`），只有状态语义才用 `--success/--warning/--danger`；**不要给标签上品牌色**（违反唯一强调色配额）。

### 2.10 一级导航 `.g-item`（折叠方案）
```html
<div class="g-item active has-sub open" data-nav="mes" onclick="navClick('mes')">
  <svg>图标</svg><span>制造执行 MES</span><span class="preview">7</span>
  <span class="g-chev"><svg>chevron</svg></span>   <!-- 有二级才显示 -->
</div>
<!-- 有二级时紧跟子项容器 -->
<div class="g-sub open"><div class="g-sub-inner"><div class="g-sub-note">7 个车间视图</div>
  <div class="g-sub-i active" onclick="navSub('mes','board')">生产看板</div>
  <div class="g-sub-grp">计划</div>
  <div class="g-sub-i" onclick="navSub('mes','plan')">排产计划</div>
</div></div>
```
- 行为（`v2.html`）：`state.navOpen` 记录展开项；`render()` 用 `prevView` 判据——**仅当模块真变了才自动展开**，否则手动收起后会被反复弹开；**手风琴**（同刻只展开一个）；`navClick` 只 toggle `.open` class，**不重建导航 DOM**（否则过渡不触发）；展开动画用 `grid-template-rows:0fr→1fr`（不写死 max-height）。
- 令牌：`.g-item.active` = `--nav-active-bg` 底 + `--accent-ink` 字 + 600；hover `--surface-2`。
- **红线**：一级与二级选中态**同色同形**（§4.3）；缩进对齐到 38px（margin-left:18 + padding-left:10 + border-left）。

### 2.11 二级导航 `.g-sub`（内联折叠，本方案核心）
- 见 2.10 结构。二级项 `.g-sub-i` 选中态与一级同款（`--nav-active-bg`/`--accent-ink`/600）。分组用 `.g-sub-grp` 小标签。
- **红线**：二级导航内联在一级项下方展开，**不是**「点一级→一级变二级、顶部返回」式（那套是备选方案②，本版未采用）。

### 2.12 筛选 `.v2-filter`（interact.js 事件委托，零后端）
```html
<div class="v2-filter">
  <input class="wb-input" placeholder="按产品名筛选" data-col="1">
  <span class="chipbar" data-col="3">
    <span class="chip active" data-val="*">全部</span>
    <span class="chip" data-val="待排产">待排产</span>
  </span>
</div>
<table class="wb-table">…</table>   <!-- 必须是 .v2-filter 的下一个含 table 的兄弟节点 -->
```
- 约定（写在 HTML 侧，不硬编码进 JS）：`input[data-col]` 按第 N 列过滤，空格分隔多列=命中任一，多 input 之间 AND；`.chipbar[data-col] > .chip` 状态芯片单选，`data-val="*"`=不过滤。目标列表 = 容器后第一个含 `<table>` 的兄弟。
- **红线**：① 有筛选必须显示「命中 N / 共 M 条」；② 0 命中必须给空态且写「为什么没有 + 下一步」（§8.6）；③ 状态芯片从数据派生去重，别手写固定几个。

### 2.13 浮层（抽屉 / Toast / 确认，全在 interact.js）
- **抽屉**：`IX.drawer({title, body, wide})` 或 `act('工单详情','wo',ref)` 经 `openDetail(kind,ref,label)` 打开右侧抽屉（`--drawer-w` 520 / wide 720），`--z-drawer:80`，遮罩 `--scrim`。三条关闭途径：遮罩点击 / Esc / 关闭钮；打开时锁 body 滚动。
- **Toast**：`IX.toast(msg,{tone:'success'|'info'|'warn'|'danger'})`，`--z-toast:100`；容器 `.ix-toasts` 写入前判 `isConnected`。
- **确认弹窗**：`IX.confirm({tone,title,body,confirmLabel,onConfirm(api)})`，`--z-modal:90`；**正文必须写后果**（`.after` 段）；危险操作 `tone:'danger'`。
- **按钮 loading**：`IX.busy(node,true/false)` 转圈；`number` input 赋非数字会被静默清空，校验前先读字符串。

---

## 3. 动作总线 `act()` / `IX` API

内联写法：`onclick="act('标签','kind',ref)"`。`act` 是事件委托入口，**不要**在 `onclick` 里用 `this`（普通调用时 `this`=window，按钮 loading 永不生效）；需要元素时由 `act` 内部传 `node`。

**kind 语义表（12 种 + 默认）**：
| kind | 行为 | 示例 |
|---|---|---|
| `wo`/`order`/`batch`/`approval` | 开详情抽屉 | `act('工单详情','wo','WO-2409-0118')` |
| `plan` | 开跟进计划抽屉 | `act('跟进计划','plan')` |
| `new` | 开新建抽屉 | `act('新建工单','new')` |
| `decide` | 决策卡批准/驳回，走二次确认（含后果） | `act('批准插单','decide')` |
| `alt` | 次要路径：含「查看/依据/详情」开抽屉，否则只提示不改数据 | `act('维持现状','alt')` |
| `export` | 异步 620ms → 成功 Toast | `act('导出','export')` |
| `refresh` | 按钮转圈 → 同步 Toast | `act('刷新','refresh')` |
| `task` | 长任务转圈 → 结果 Toast（**不做假进度条**） | `act('生成建议','task')` |
| `switch` | 分段控件：真切激活态 + 提示 | `act('切换为按日','switch')` |
| `danger` | 不可撤销确认弹窗 | `act('删除记录','danger')` |
| `toast`（默认） | 纯反馈 | `act('已保存','toast')` |

**公共 API**（`window.IX`）：`act` · `toast(msg,opts)` · `drawer(opts)` · `confirm(opts)` · `busy(node,bool)` · `ic(name)` · `esc()` · `skeleton()`。

---

## 4. 页面模板：工作现场语言（四段，UI-SPEC §8）

任何业务页按此四段从上到下排，信息不许缺：
1. **页头状态带**（§2.4）：一句话结论 + 带基准环比的指标带。
2. **需要你决定**（§2.6）：决策卡（双列，每模块 ≥2 张），含优先级/期限/元数据/带代价概率的建议/操作。
3. **归因条**（§2.7）：现象 → 根因 → 建议动作。
4. **主体 + AI 时间轴**（§2.3/§2.8）：表格/明细 + 底部 AI 轨迹。

**主按钮归属（filled primary 一屏只一个）**：有决策卡归决策卡的主操作；否则归页头主操作；其余一律 secondary/outline/text。

**内容完整度下限（§8.6，验收硬指标）**：单页可见文本片段 ≥ 120，其中 >20 字的 ≥ 5 条；每个模块 2 张决策卡；空状态写原因+下一步。

---

## 5. 红线 & 自检清单（详 UI-SPEC §0 / §10）

**三条红线（违反即返工）**：① 只改本地不动线上；② 信息不许裁；③ 界面不许自我说明。
**高频反模式（已复发，必查）**：
- 抄线上 CSS 漏/错声明：同属性多条声明后者赢；字体栈越现代越靠前。
- 静默兜底吃内容：凡 `x || 默认` 必配「取到了」断言。
- 占位渲染器冒充页面：`switch` 的 `default` 分支兜住 16 个模块却无人察觉——`default` 必须断言「正常路由不会命中它」。
- 只修看到的那一处没扫同级分支：曾「财务中心贴主导航」实际是 4 个渲染分支里 3 个缺 `.mod-main` 包裹。
- CSS 变量引用未定义不报错：`silent.css` 曾引 `--accent-active` 而 `tokens.css` 未定义→按下态静默失效。用 `audit-tokens.js` 静态查（引用集 vs 定义集差集 + 硬编码 hex 扫描）。
- 手工维护派生副本必漂移：改完 `v2.html`/`chat-v2.html` 跑 `derive-silent.js` 重新派生 `v2-silent.html`/`chat-v2-silent.html`。

**提交前自检（摘）**：① 无硬编码 hex；② 强调色只出现在 link/focus-ring/选中/主按钮；③ 卡片无边框留影；④ 圆角在阶梯内（无 14px）；⑤ 展开/收起只改 class 不重建 DOM；⑥ 同刻只展开一个模块；⑦ 主按钮一屏唯一；⑧ 决策卡双列 ≥2；⑨ 空状态写原因+下一步；⑩ 跑 `node --check` + `audit-tokens.js` + `derive-silent.js`。

---

## 6. 配套文件索引
- `tokens.css` — 令牌真值（:root + dark）
- `silent.css` — 皮肤覆盖层（必须在最后加载）
- `demo/v2.html` — 原型（render* 纯函数 + 导航折叠 + act 入口）
- `demo/chat-v2.html` — 对话页原型
- `demo/interact.js` — 交互层（IX 动作总线 / 抽屉 / Toast / 确认 / 筛选）
- `demo/interact.css` — 浮层视觉
- `UI-SPEC.md` — 完整规则与推导（v1.7）
- `derive-silent.js` / `audit-tokens.js` — 防漂移工具
