import{r as t,b as x,j as f}from"./index-D5kTq3fw.js";const g=`/* 老板驾驶舱 · 智能场景。3D 素材只承载空间；标签、卡片、数字和交互全部为 DOM。 */\r
var boardSceneDetail='',boardSceneCache=null,boardSceneAgent='';\r
\r
async function renderBoardScene(){\r
  const box=document.getElementById('boardBody');if(!box)return;\r
  box.innerHTML='<div class="scene-loading"><span></span><b>正在连接智能场景</b><small>同步设备、采购、生产、质量与物流数据</small></div>';\r
  const safe=async(url,fallback)=>{try{return await api(url);}catch(e){return fallback;}};\r
  if(!boardSceneCache){\r
    const [erp,orders,roster]=await Promise.all([safe('/api/erp/dashboard',{}),safe('/api/orders',[]),safe('/api/workbench/roster',[])]);\r
    boardSceneCache={erp:erp||{},orders:orders||[],roster:roster||[]};\r
  }\r
  if(boardSceneDetail==='factory')return _boardSceneDetail(box,boardSceneCache);\r
  if(boardSceneDetail==='operations')return _boardSceneOperationsDetail(box,boardSceneCache);\r
  _boardSceneOverview(box,boardSceneCache);\r
}\r
function boardSceneRefresh(){boardSceneCache=null;renderBoardScene();}\r
function boardSceneOpenFactory(){boardSceneDetail='factory';renderBoardScene();}\r
function boardSceneCloseFactory(){boardSceneDetail='';renderBoardScene();}\r
function boardSceneOpenOperations(){boardSceneDetail='operations';renderBoardScene();}\r
function boardSceneSelectAgent(id){boardSceneAgent=id;renderBoardScene();}\r
function boardSceneChat(id){const a=(boardSceneCache&&boardSceneCache.roster||[]).find(x=>x.agent_id===id);if(typeof openBusinessExpert==='function')return openBusinessExpert(id,(a&&a.desc)||'请汇报当前工作，并协助处理相关业务。');view('experts');}\r
function boardSceneOpenErp(tab){if(typeof erpTab!=='undefined')erpTab=tab||'dashboard';view('erp');}\r
function boardSceneOpenLogistics(){view('trade');}\r
\r
// "待出运"这个数字直接从 orders 数据里数——\r
// producing(生产中，快出运)+shipped(已发货未送达) 这两个状态算"物流出运环节"，不再依赖\r
// 已经删除的 /api/trade/workbench 聚合接口，避免这张卡片永远显示假的0。\r
function _sceneStats(data){\r
  const d=data.erp||{},orders=data.orders||[],wo=d.wo_status_counts||{},eq=d.equipment_status_counts||{};\r
  const activeWo=Object.entries(wo).filter(([s])=>!['completed','cancelled'].includes(s)).reduce((n,[,v])=>n+(v||0),0);\r
  const running=(eq.running||0)+(eq.busy||0),tracking=orders.filter(o=>o.tracking_no||['shipped','in_transit'].includes(o.status)).length;\r
  const shipping=orders.filter(o=>['producing','shipped'].includes(o.status)).length;\r
  return {equipment:d.equipment_total||0,running,exceptions:(d.low_stock_count||0)+(d.mrp_shortfall_count||0)+(d.open_qc_count||0),incoming:d.open_po_count||0,shipping,tracking,activeWo,inventory:d.inventory_item_count||0,qc:d.open_qc_count||0};\r
}\r
\r
function _sceneMonitor(data){\r
  const s=_sceneStats(data);\r
  return \`<section class="scene-card scene-monitor"><i class="scene-monitor-energy"></i><i class="scene-monitor-rail left"></i><i class="scene-monitor-rail right"></i><i class="scene-monitor-corner c1"></i><i class="scene-monitor-corner c2"></i><i class="scene-monitor-corner c3"></i><i class="scene-monitor-corner c4"></i><i class="scene-screw s1"></i><i class="scene-screw s2"></i><i class="scene-screw s3"></i><i class="scene-screw s4"></i><div class="scene-monitor-inner"><header><h3>监控中心 <em>（预留）</em></h3><button onclick="toast('监控接入空间已预留，可绑定车间摄像头','ok')">ⓘ</button></header><div class="scene-camera-state"><span class="camera-icon"></span><b>摄像头状态</b><i></i><small>离线 0 / 总数 0</small></div><div class="scene-camera-grid">\${[1,2,3,4].map(i=>\`<button onclick="toast('CAM \${String(i).padStart(2,'0')} 暂未接入','ok')"><small>CAM \${String(i).padStart(2,'0')}</small><span></span><b>暂无画面</b></button>\`).join('')}</div><footer><span><i></i>设备异常 <b>\${s.exceptions}</b></span><span><i></i>运行设备 <b>\${s.running}</b></span></footer></div></section>\`;\r
}\r
\r
function _sceneFactory(data,expanded){\r
  const s=_sceneStats(data);\r
  const zones=[['A','原料仓储',s.inventory+' 项物料','inventory',85],['B','生产加工',s.activeWo+' 张工单','wo',67],['C','质量检验',s.qc+' 项待检','qc',46],['D','成品仓储',s.shipping+' 项待出运','inventory',23]];\r
  return \`<section class="scene-card scene-factory \${expanded?'expanded':''}"><header><div><h3>智能车间</h3><small>采购、仓储、生产、质量和出运的实时业务映射</small></div></header><div class="scene-factory-stage"><img src="/static/scenes/intelligent-factory-generated.jpg" alt="智能车间三维场景">\${zones.map(z=>\`<button class="scene-zone-tag" style="left:\${z[4]}%" onclick="boardSceneOpenErp('\${z[3]}')"><i>\${z[0]}</i><span><b>\${z[1]}</b><small>\${z[2]}</small></span><em></em></button>\`).join('')}<button class="scene-state-pill equipment" onclick="boardSceneOpenErp('equipment')"><i></i>设备运行 <small>\${s.running}/\${s.equipment} 台</small></button><button class="scene-state-pill logistics" onclick="boardSceneOpenLogistics()"><i></i>物流出库 <small>\${s.shipping} 项</small></button><button class="scene-door-label out" onclick="boardSceneOpenLogistics()">出货区</button><button class="scene-door-label in" onclick="boardSceneOpenErp('po')">进货区</button><button class="scene-truck-callout" onclick="boardSceneOpenLogistics()"><i></i><span><strong>装车与物流跟踪</strong><small>待装车 <b>\${s.shipping}</b> 单　运输中 <b>\${s.tracking}</b> 单</small></span></button><button class="scene-truck-hit" onclick="boardSceneOpenLogistics()" aria-label="查看装车与物流"></button><button class="scene-enter" onclick="\${expanded?'boardSceneCloseFactory()':'boardSceneOpenFactory()'}">\${expanded?'返回总览':'进入车间'} <b>›</b></button></div></section>\`;\r
}\r
\r
function _sceneOperations(data){\r
  const s=_sceneStats(data);\r
  const tags=[\r
    ['获客 Agent','customer_dev',24,28],['客户开发 Agent','biz_communication',76,28],\r
    ['智能报价 Agent','inquiry_quote',19,54],['财务 Agent','finance',81,54],\r
    ['仓储 Agent','operations',23,84],['发货 Agent','order_fulfillment',77,84]\r
  ];\r
  return \`<section class="scene-card scene-operations"><header><div><h3>数字运营中心</h3><small>AI TEAM OPERATIONS</small></div></header><div class="scene-operations-stage scene-hud-stage"><img src="/static/scenes/digital-operations-generated.jpg" alt="数字员工运营中心三维场景">\${tags.map((t,i)=>\`<button class="scene-agent-tag scene-deskplate depth-\${i<2?'far':i<4?'mid':'near'}" style="left:\${t[2]}%;top:\${t[3]}%" onclick="event.stopPropagation();boardSceneChat('\${t[1]}')"><i>\${String(i+1).padStart(2,'0')}</i><span>\${t[0]}</span><u></u><small>进入协作</small></button>\`).join('')}<button class="scene-chief scene-chief-hud" onclick="event.stopPropagation();boardSceneOpenOperations()">运营中枢<small>\${s.activeWo+s.incoming} 项任务协同中</small></button><button class="scene-enter" onclick="boardSceneOpenOperations()">进入运营中心 <b>›</b></button></div></section>\`;\r
}\r
\r
function _sceneSummary(data){\r
  const s=_sceneStats(data),stopped=Math.max(0,s.equipment-s.running);\r
  const cards=[['gear','运行设备',s.running,'台',\`正常 <b>\${s.running}</b>　停机 \${stopped}\`,"boardSceneOpenErp('equipment')"],['alert','待处理异常',s.exceptions,'项',\`紧急 <b>\${Math.min(2,s.exceptions)}</b>　一般 \${Math.max(0,s.exceptions-2)}\`,"boardSceneOpenErp('dashboard')"],['truck','今日出入库',s.incoming+s.shipping,'单',\`出库 <b>\${s.shipping}</b>　入库 \${s.incoming}\`,"boardSceneOpenLogistics()"]];\r
  return \`<section class="scene-card scene-summary"><header><h3>场景运行概况</h3><button onclick="boardSceneRefresh()">刷新数据</button></header><div class="scene-metrics">\${cards.map((c,i)=>\`<button class="m\${i}" onclick="\${c[5]}"><i class="\${c[0]}"></i><span><small>\${c[1]}</small><strong>\${c[2]} <u>\${c[3]}</u></strong><em>\${c[4]}</em></span></button>\`).join('')}</div><div class="scene-dynamic"><i></i><b>跨场景动态：</b><p>车间设备运行稳定，原料库存充足，<strong>\${s.activeWo}</strong> 个订单正在生产，预计今日 <strong>18:00</strong> 完成 <strong>\${s.shipping}</strong> 个订单出库。</p></div></section>\`;\r
}\r
\r
function _boardSceneOverview(box,data){box.innerHTML=\`<div class="scene-root"><svg class="scene-clip-defs" width="0" height="0" aria-hidden="true"><defs><clipPath id="sceneFactorySmoothNotch" clipPathUnits="objectBoundingBox"><path d="M0 0H1V1H.235C.217 1 .203 .985 .203 .967V.915C.203 .901 .192 .89 .178 .89H0Z"/></clipPath></defs></svg><div class="scene-dashboard">\${_sceneMonitor(data)}\${_sceneFactory(data,false)}\${_sceneOperations(data)}\${_sceneSummary(data)}</div></div>\`;}\r
function _boardSceneDetail(box,data){\r
  const s=_sceneStats(data);\r
  box.innerHTML=\`<div class="scene-root scene-detail"><header class="scene-detail-head"><div><h2>智能车间透视</h2><p>点击区域进入 ERP 对应功能</p></div><button onclick="boardSceneCloseFactory()">返回智能场景</button></header><div class="scene-detail-layout"><aside><h3>车间业务分区</h3>\${[['A','原料仓储','inventory',s.inventory+' 项物料'],['B','生产加工','wo',s.activeWo+' 张工单'],['C','质量检验','qc',s.qc+' 项待检'],['D','成品仓储','inventory',s.shipping+' 项待出运'],['E','设备运行','equipment',s.running+'/'+s.equipment+' 台运行']].map(x=>\`<button onclick="boardSceneOpenErp('\${x[2]}')"><i>\${x[0]}</i><span><b>\${x[1]}</b><small>\${x[3]}</small></span><em>›</em></button>\`).join('')}<button onclick="boardSceneOpenLogistics()"><i>F</i><span><b>装车与出运</b><small>\${s.tracking} 单运输中</small></span><em>›</em></button></aside>\${_sceneFactory(data,true)}</div></div>\`;\r
}\r
\r
function _boardSceneOperationsDetail(box,data){\r
  const defaults=[['customer_dev','获客 Agent','客','全球市场搜索、潜在客户发现、企业筛选与客户信息收集'],['biz_communication','客户开发 Agent','邮','客户分析、开发信生成、个性化邮件与触达跟进'],['inquiry_quote','智能报价 Agent','价','询盘解析、产品匹配、成本利润核算与自动报价'],['finance','财务 Agent','财','订单金额、收款、应收账款、成本与利润分析'],['operations','仓储 Agent','仓','库存查询、库存锁定、备货与出库管理'],['order_fulfillment','发货 Agent','运','物流匹配、运费计算、装箱、发货与物流追踪']];\r
  const source=data.roster||[],group={inquiry_quote:'customer_dev',order_fulfillment:'operations'},agents=defaults.map(d=>{const live=source.find(x=>x.agent_id===(group[d[0]]||d[0]))||{};return{agent_id:d[0],name:d[1],icon:d[2],desc:d[3],status:live.status||'idle',today_count:live.today_count||0,today_pending:live.today_pending||0,today_error:live.today_error||0};});\r
  const selected=agents.find(x=>x.agent_id===boardSceneAgent)||agents[0];boardSceneAgent=selected.agent_id;\r
  const spots=[[9,8,32,25,25,33],[59,8,32,25,75,33],[0,34,26,23,13,57],[74,34,26,23,87,57],[1,63,29,32,15,89],[70,63,29,32,85,89]],activeSpot=spots[agents.indexOf(selected)],done=source.reduce((n,a)=>n+(a.today_count||0),0),pending=source.reduce((n,a)=>n+(a.today_pending||0),0);\r
  const status=a=>a.today_error?'异常':a.status==='busy'?'正在工作':a.today_pending?'有待处理':'待命';\r
  box.innerHTML=\`<div class="scene-root scene-office-detail"><header class="scene-detail-head"><div><h2>数字运营中心</h2><p>数字办公室放大视图 · 点击任意工位，右侧查看职责、状态与任务</p></div><button onclick="boardSceneCloseFactory()">返回智能场景</button></header><div class="scene-office-kpis"><button onclick="view('experts')"><small>在线专家</small><b>\${agents.filter(a=>a.status==='busy').length}<i>位</i></b></button><button onclick="setBoardTab('ai')"><small>执行中任务</small><b>\${pending}<i>项</i></b></button><button onclick="setBoardTab('ai')"><small>今日完成</small><b>\${done}<i>项</i></b></button><button onclick="view('automation')"><small>自动化流程</small><b>6<i>条</i></b></button></div><div class="scene-office-live"><section class="scene-workstation-map scene-hud-stage"><img src="/static/scenes/digital-operations-generated.jpg" alt="数字运营中心放大场景"><svg class="scene-active-link" viewBox="0 0 1000 620" preserveAspectRatio="none" aria-hidden="true"><path d="M500 350 Q\${activeSpot[4]*10} \${activeSpot[5]*6.2} \${activeSpot[4]*10} \${activeSpot[5]*6.2}"/><circle cx="\${activeSpot[4]*10}" cy="\${activeSpot[5]*6.2}" r="7"/></svg>\${agents.map((a,i)=>\`<button class="scene-workstation depth-\${i<2?'far':i<4?'mid':'near'} \${a.agent_id===selected.agent_id?'active':''}" style="left:\${spots[i][0]}%;top:\${spots[i][1]}%;width:\${spots[i][2]}%;height:\${spots[i][3]}%" onclick="boardSceneSelectAgent('\${a.agent_id}')" aria-label="选择\${esc(a.name)}工位"><span class="scene-workstation-plate"><i>\${String(i+1).padStart(2,'0')}</i><b>\${esc(a.name)}</b><u class="\${a.today_error?'error':a.status==='busy'?'busy':''}"></u><small>\${status(a)} · 完成 \${a.today_count||0}</small></span></button>\`).join('')}<button class="scene-live-chief scene-chief-hud" onclick="boardSceneChat('\${selected.agent_id}')"><i>AI</i><span><b>运营中枢</b><small>正在协调 \${esc(selected.name)}</small></span></button></section><aside class="scene-selected-agent"><header><span><b>\${selected.icon||'AI'}</b><i><strong>\${esc(selected.name)}</strong><small>\${status(selected)}</small></i></span></header><div><small>当前职责</small><p>\${esc(selected.desc||'跨部门业务协同与智能任务执行')}</p></div><section><span><b>\${selected.today_count||0}</b><small>今日完成</small></span><span><b>\${selected.today_pending||0}</b><small>等待处理</small></span><span><b>\${selected.today_error||0}</b><small>异常</small></span></section><button class="primary" onclick="boardSceneChat('\${selected.agent_id}')">开始对话</button><button onclick="setBoardTab('ai')">查看全部任务</button></aside></div><div class="scene-office-bottom"><section><header><h3>当前协同任务</h3><button onclick="setBoardTab('ai')">查看全部</button></header><div>\${[['客户洞察','customer_dev'],['邮件触达','customer_dev'],['生成报价','finance'],['订单履约','operations']].map((x,i)=>\`<button onclick="boardSceneChat('\${x[1]}')"><i>\${i+1}</i><span><b>\${x[0]}</b><small>\${i<3?'自动执行中':'待确认'}</small></span></button>\`).join('<em>›</em>')}</div></section><aside><h3>能力入口</h3><button onclick="view('kb')">企业知识库 <b>›</b></button><button onclick="view('toolbox')">AI 工具箱 <b>›</b></button><button onclick="view('automation')">自动化任务 <b>›</b></button></aside></div></div>\`;\r
}\r
`,u=`/* 老板驾驶舱 · 智能场景 */\r
.board-scene-mode {\r
  background: #f4f7f8 !important;\r
}\r
\r
.board-scene-mode .board-view-bar {\r
  margin-bottom: 12px;\r
}\r
\r
.scene-root {\r
  --scene-teal: #07998c;\r
  --scene-ink: #15262d;\r
  --scene-muted: #76868e;\r
  color: var(--scene-ink);\r
  font-family: var(--font);\r
}\r
\r
.scene-root *,\r
.scene-root *::before,\r
.scene-root *::after {\r
  box-sizing: border-box;\r
}\r
\r
.scene-root button {\r
  font-family: inherit;\r
  cursor: pointer;\r
}\r
\r
.scene-clip-defs {\r
  position: absolute;\r
  width: 0;\r
  height: 0;\r
  pointer-events: none;\r
}\r
\r
.scene-loading {\r
  min-height: 520px;\r
  display: grid;\r
  place-content: center;\r
  justify-items: center;\r
  gap: 8px;\r
  color: #8b979e;\r
}\r
\r
.scene-loading > span {\r
  width: 30px;\r
  height: 30px;\r
  border: 2px solid #dce5e7;\r
  border-top-color: var(--accent);\r
  border-radius: 50%;\r
  animation: sceneSpin .8s linear infinite;\r
}\r
\r
.scene-loading b {\r
  color: #273740;\r
  font-size: 13px;\r
}\r
\r
.scene-loading small {\r
  font-size: 10px;\r
}\r
\r
@keyframes sceneSpin {\r
  to { transform: rotate(360deg); }\r
}\r
\r
/* 四个场景采用错层咬合布局，比例对应确认效果图。 */\r
.scene-dashboard {\r
  position: relative;\r
  height: clamp(562px, calc(100vh - 158px), 820px);\r
}\r
\r
.scene-card {\r
  position: absolute;\r
  min-width: 0;\r
  border: 1px solid #dce4e7;\r
  border-radius: 15px;\r
  background: #fff;\r
  box-shadow: 0 8px 26px rgba(34, 55, 63, .07);\r
}\r
\r
.scene-monitor {\r
  z-index: 4;\r
  left: 0;\r
  top: 0;\r
  width: 30%;\r
  height: 53%;\r
}\r
\r
.scene-factory {\r
  z-index: 3;\r
  left: 31%;\r
  top: 0;\r
  width: 69%;\r
  height: 60.5%;\r
}\r
\r
.scene-operations {\r
  z-index: 1;\r
  left: 0;\r
  top: 54.5%;\r
  width: 44%;\r
  height: 45.5%;\r
}\r
\r
.scene-summary {\r
  z-index: 2;\r
  left: 45%;\r
  top: 63%;\r
  width: 55%;\r
  height: 37%;\r
}\r
\r
/* 监控中心：独立的机械舱体，而不是普通圆角卡片。 */\r
.scene-monitor {\r
  overflow: hidden;\r
  border: 0;\r
  border-radius: 0;\r
  background: linear-gradient(145deg, #aebbc1, #ecf1f3 46%, #9ba9af);\r
  clip-path: polygon(\r
    0 24px, 23px 0, 38% 0, 42% 8px, 78% 8px, 82% 0,\r
    calc(100% - 25px) 0, 100% 25px, 100% calc(100% - 28px),\r
    calc(100% - 27px) 100%, 25px 100%, 0 calc(100% - 25px)\r
  );\r
  filter: drop-shadow(0 9px 12px rgba(35, 55, 63, .16));\r
  box-shadow: none;\r
}\r
\r
.scene-monitor::before {\r
  content: "";\r
  position: absolute;\r
  z-index: 1;\r
  inset: 3px;\r
  background:\r
    linear-gradient(135deg, rgba(255, 255, 255, .96), rgba(233, 239, 241, .98)),\r
    repeating-linear-gradient(90deg, transparent 0 10px, rgba(137, 156, 164, .08) 10px 11px);\r
  clip-path: polygon(\r
    0 22px, 22px 0, 37% 0, 41% 8px, 79% 8px, 83% 0,\r
    calc(100% - 23px) 0, 100% 23px, 100% calc(100% - 25px),\r
    calc(100% - 25px) 100%, 23px 100%, 0 calc(100% - 23px)\r
  );\r
}\r
\r
.scene-monitor::after {\r
  content: "";\r
  position: absolute;\r
  z-index: 2;\r
  inset: 9px;\r
  border: 1px solid #aab8be;\r
  background: rgba(250, 252, 253, .88);\r
  clip-path: polygon(\r
    0 18px, 18px 0, calc(100% - 42px) 0, calc(100% - 30px) 9px,\r
    calc(100% - 13px) 9px, 100% 25px, 100% calc(100% - 18px),\r
    calc(100% - 18px) 100%, 18px 100%, 0 calc(100% - 18px)\r
  );\r
  box-shadow: inset 0 0 0 4px rgba(255, 255, 255, .78);\r
}\r
\r
.scene-monitor-inner {\r
  position: absolute;\r
  z-index: 5;\r
  inset: 13px 15px 12px;\r
  display: flex;\r
  min-height: 0;\r
  flex-direction: column;\r
  padding: 10px 11px 8px;\r
}\r
\r
.scene-monitor-inner header {\r
  display: flex;\r
  align-items: center;\r
  justify-content: space-between;\r
  flex: 0 0 27px;\r
  padding: 0 2px;\r
}\r
\r
.scene-monitor h3 {\r
  margin: 0;\r
  color: #14262e;\r
  font-size: 17px;\r
  letter-spacing: .01em;\r
}\r
\r
.scene-monitor h3 em {\r
  color: #8a989e;\r
  font-size: 9px;\r
  font-style: normal;\r
  font-weight: 500;\r
}\r
\r
.scene-monitor header button {\r
  width: 21px;\r
  height: 21px;\r
  padding: 0;\r
  border: 1px solid #aebbc0;\r
  border-radius: 50%;\r
  background: rgba(255, 255, 255, .9);\r
  color: #5c6f77;\r
  font-size: 11px;\r
}\r
\r
.scene-monitor-energy {\r
  position: absolute;\r
  z-index: 8;\r
  left: 39%;\r
  top: 5px;\r
  width: 25%;\r
  height: 4px;\r
  border-radius: 4px;\r
  background: linear-gradient(90deg, #19c6b6, #068d83);\r
  box-shadow: 0 0 9px rgba(15, 176, 162, .52);\r
}\r
\r
.scene-monitor-rail {\r
  position: absolute;\r
  z-index: 8;\r
  top: 37%;\r
  width: 5px;\r
  height: 28%;\r
  border: 1px solid #789097;\r
  border-radius: 4px;\r
  background: repeating-linear-gradient(180deg, #16c2b2 0 6px, #d7e0e3 6px 9px);\r
  box-shadow: 0 0 6px rgba(18, 185, 170, .38);\r
}\r
\r
.scene-monitor-rail.left { left: 5px; }\r
.scene-monitor-rail.right { right: 5px; }\r
\r
.scene-monitor-corner {\r
  position: absolute;\r
  z-index: 7;\r
  width: 31px;\r
  height: 31px;\r
  border-color: #7f9299;\r
  opacity: .72;\r
}\r
\r
.scene-monitor-corner.c1 {\r
  left: 10px;\r
  top: 10px;\r
  border-top: 2px solid;\r
  border-left: 2px solid;\r
}\r
\r
.scene-monitor-corner.c2 {\r
  right: 10px;\r
  top: 10px;\r
  border-top: 2px solid;\r
  border-right: 2px solid;\r
}\r
\r
.scene-monitor-corner.c3 {\r
  left: 10px;\r
  bottom: 10px;\r
  border-bottom: 2px solid;\r
  border-left: 2px solid;\r
}\r
\r
.scene-monitor-corner.c4 {\r
  right: 10px;\r
  bottom: 10px;\r
  border-right: 2px solid;\r
  border-bottom: 2px solid;\r
}\r
\r
.scene-screw {\r
  position: absolute;\r
  z-index: 9;\r
  width: 7px;\r
  height: 7px;\r
  border: 2px solid #71868e;\r
  border-radius: 50%;\r
  background: #edf3f4;\r
  box-shadow: 0 0 0 2px rgba(255, 255, 255, .85);\r
}\r
\r
.scene-screw.s1 { left: 10px; top: 11px; }\r
.scene-screw.s2 { right: 11px; top: 12px; }\r
.scene-screw.s3 { left: 11px; bottom: 11px; }\r
.scene-screw.s4 { right: 11px; bottom: 11px; }\r
\r
.scene-camera-state {\r
  display: flex;\r
  align-items: center;\r
  flex: 0 0 33px;\r
  gap: 7px;\r
  margin: 7px 0;\r
  padding: 0 9px;\r
  border: 1px solid #c6d1d5;\r
  border-radius: 7px;\r
  background: linear-gradient(180deg, rgba(255, 255, 255, .96), rgba(239, 244, 245, .9));\r
  color: #64757d;\r
  box-shadow: inset 0 1px 0 #fff;\r
}\r
\r
.scene-camera-state .camera-icon {\r
  position: relative;\r
  width: 17px;\r
  height: 12px;\r
  border: 2px solid #758990;\r
  border-radius: 3px;\r
}\r
\r
.scene-camera-state .camera-icon::after {\r
  content: "";\r
  position: absolute;\r
  right: -7px;\r
  top: 2px;\r
  border: 3px solid transparent;\r
  border-right: 0;\r
  border-left: 5px solid #758990;\r
}\r
\r
.scene-camera-state b {\r
  font-size: 9px;\r
}\r
\r
.scene-camera-state > i {\r
  width: 7px;\r
  height: 7px;\r
  border-radius: 50%;\r
  background: #20ad72;\r
  box-shadow: 0 0 0 3px rgba(32, 173, 114, .12);\r
}\r
\r
.scene-camera-state small {\r
  margin-left: auto;\r
  font-size: 8px;\r
}\r
\r
.scene-camera-grid {\r
  display: grid;\r
  min-height: 0;\r
  flex: 1;\r
  grid-template-columns: 1fr 1fr;\r
  grid-template-rows: 1fr 1fr;\r
  gap: 7px;\r
}\r
\r
.scene-camera-grid button {\r
  position: relative;\r
  display: grid;\r
  place-content: center;\r
  justify-items: center;\r
  border: 1px solid #c3ced2;\r
  border-radius: 5px;\r
  background:\r
    linear-gradient(145deg, rgba(239, 243, 245, .98), rgba(214, 221, 225, .96)),\r
    repeating-linear-gradient(0deg, transparent 0 10px, rgba(118, 135, 142, .04) 10px 11px);\r
  color: #788990;\r
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .9);\r
}\r
\r
.scene-camera-grid button:hover {\r
  border-color: #4db7ae;\r
  background: linear-gradient(145deg, #f2f7f7, #dce8e8);\r
}\r
\r
.scene-camera-grid button > small {\r
  position: absolute;\r
  left: 7px;\r
  top: 6px;\r
  color: #95a2a8;\r
  font: 700 7px/1 ui-monospace, monospace;\r
}\r
\r
.scene-camera-grid button > span {\r
  position: relative;\r
  width: 27px;\r
  height: 19px;\r
  margin-bottom: 5px;\r
  border: 2px solid #89999f;\r
  border-radius: 4px;\r
}\r
\r
.scene-camera-grid button > span::after {\r
  content: "";\r
  position: absolute;\r
  right: -9px;\r
  top: 4px;\r
  border: 4px solid transparent;\r
  border-right: 0;\r
  border-left: 6px solid #89999f;\r
}\r
\r
.scene-camera-grid button > b {\r
  font-size: 8px;\r
}\r
\r
.scene-monitor footer {\r
  display: flex;\r
  align-items: end;\r
  flex: 0 0 19px;\r
  gap: 16px;\r
  padding: 6px 2px 0;\r
  color: #77888f;\r
  font-size: 8px;\r
}\r
\r
.scene-monitor footer span {\r
  display: flex;\r
  align-items: center;\r
  gap: 4px;\r
}\r
\r
.scene-monitor footer i {\r
  width: 5px;\r
  height: 5px;\r
  border-radius: 50%;\r
  background: #16aa9e;\r
}\r
\r
.scene-monitor footer span:first-child i { background: #ef665c; }\r
.scene-monitor footer b { color: #293e47; }\r
\r
/* 智能车间：大场景与下方卡片通过白色连接舌片咬合。 */\r
.scene-factory {\r
  display: flex;\r
  overflow: hidden;\r
  flex-direction: column;\r
}\r
\r
.scene-factory:not(.expanded) {\r
  overflow: hidden;\r
  border-radius: 15px;\r
  clip-path: url(#sceneFactorySmoothNotch);\r
  filter: drop-shadow(0 9px 16px rgba(34, 55, 63, .1));\r
  box-shadow: none;\r
}\r
\r
.scene-factory:not(.expanded)::before {\r
  content: "";\r
  position: absolute;\r
  z-index: 20;\r
  left: 1.5%;\r
  bottom: 10.6%;\r
  width: 16.5%;\r
  height: 3px;\r
  border-radius: 3px;\r
  background: linear-gradient(90deg, transparent, #18b8aa 18%, #079b8f 82%, transparent);\r
  box-shadow: 0 0 6px rgba(10, 164, 151, .45);\r
}\r
\r
.scene-factory:not(.expanded)::after {\r
  content: "";\r
  position: absolute;\r
  z-index: 21;\r
  left: 18.1%;\r
  bottom: 9.4%;\r
  width: 8px;\r
  height: 8px;\r
  border: 2px solid #fff;\r
  border-radius: 50%;\r
  background: #0aa497;\r
  box-shadow: 0 0 0 3px rgba(10, 164, 151, .16), 0 0 7px rgba(10, 164, 151, .55);\r
}\r
\r
.scene-factory > header {\r
  position: relative;\r
  z-index: 8;\r
  display: flex;\r
  align-items: center;\r
  flex: 0 0 45px;\r
  padding: 9px 17px 5px;\r
  border-radius: 15px 15px 0 0;\r
  background: #fff;\r
}\r
\r
.scene-factory h3,\r
.scene-operations h3 {\r
  margin: 0;\r
  color: #14262e;\r
  font-size: 18px;\r
}\r
\r
.scene-factory header small {\r
  display: block;\r
  margin-top: 2px;\r
  color: #829097;\r
  font-size: 8px;\r
}\r
\r
.scene-factory-stage {\r
  position: relative;\r
  min-height: 0;\r
  flex: 1;\r
  margin: 0 9px 9px;\r
  overflow: hidden;\r
  border-radius: 10px;\r
  background: #f7fafb;\r
}\r
\r
.scene-factory-stage > img {\r
  position: absolute;\r
  inset: 0;\r
  width: 100%;\r
  height: 100%;\r
  object-fit: cover;\r
  object-position: center 54%;\r
  pointer-events: none;\r
}\r
\r
.scene-factory-stage::after {\r
  content: "";\r
  position: absolute;\r
  z-index: 2;\r
  inset: 0;\r
  pointer-events: none;\r
  box-shadow:\r
    inset 0 0 0 1px rgba(255, 255, 255, .82),\r
    inset 0 -22px 30px rgba(35, 55, 63, .035);\r
}\r
\r
.scene-zone-tag {\r
  position: absolute;\r
  z-index: 8;\r
  top: 4%;\r
  display: flex;\r
  align-items: center;\r
  gap: 6px;\r
  padding: 5px 9px;\r
  border: 1px solid #22a99d;\r
  border-radius: 6px;\r
  background: rgba(255, 255, 255, .96);\r
  color: #28383f;\r
  box-shadow: 0 5px 13px rgba(22, 73, 70, .12);\r
  transform: translateX(-50%);\r
  white-space: nowrap;\r
  transition: transform .18s, box-shadow .18s;\r
}\r
\r
.scene-zone-tag:hover {\r
  z-index: 13;\r
  transform: translateX(-50%) translateY(-3px);\r
  box-shadow: 0 9px 20px rgba(13, 153, 141, .23);\r
}\r
\r
.scene-zone-tag > i {\r
  display: grid;\r
  place-items: center;\r
  width: 20px;\r
  height: 20px;\r
  border-radius: 4px;\r
  background: #e3f5f3;\r
  color: #087e74;\r
  font-size: 9px;\r
  font-style: normal;\r
  font-weight: 800;\r
}\r
\r
.scene-zone-tag span b {\r
  display: block;\r
  font-size: 9px;\r
}\r
\r
.scene-zone-tag span small {\r
  display: block;\r
  margin-top: 1px;\r
  color: #819097;\r
  font-size: 7px;\r
}\r
\r
.scene-zone-tag > em {\r
  position: absolute;\r
  left: 50%;\r
  top: 100%;\r
  width: 2px;\r
  height: 30px;\r
  background: #13a497;\r
  transform: rotate(27deg);\r
  transform-origin: top;\r
}\r
\r
.scene-zone-tag > em::after {\r
  content: "";\r
  position: absolute;\r
  left: -3px;\r
  bottom: -4px;\r
  width: 8px;\r
  height: 8px;\r
  border: 2px solid #fff;\r
  border-radius: 50%;\r
  background: #13a497;\r
  box-shadow: 0 0 0 2px rgba(19, 164, 151, .24);\r
}\r
\r
.scene-state-pill {\r
  position: absolute;\r
  z-index: 9;\r
  display: flex;\r
  align-items: center;\r
  gap: 5px;\r
  padding: 6px 10px;\r
  border: 0;\r
  border-radius: 7px;\r
  background: linear-gradient(180deg, #19ad9f, #078a7f);\r
  color: #fff;\r
  font-size: 9px;\r
  font-weight: 700;\r
  box-shadow: 0 6px 14px rgba(8, 137, 126, .26);\r
  transition: transform .18s;\r
}\r
\r
.scene-state-pill:hover { transform: translateY(-3px); }\r
\r
.scene-state-pill > i {\r
  width: 7px;\r
  height: 7px;\r
  border-radius: 50%;\r
  background: #a2eddd;\r
  box-shadow: 0 0 0 3px rgba(156, 234, 217, .18);\r
}\r
\r
.scene-state-pill small {\r
  font-size: 7px;\r
  opacity: .9;\r
}\r
\r
.scene-state-pill.equipment { left: 40%; top: 42%; }\r
.scene-state-pill.logistics { left: 13%; right: auto; top: 49%; }\r
\r
.scene-door-label {\r
  position: absolute;\r
  z-index: 8;\r
  border: 0;\r
  background: rgba(255, 255, 255, .82);\r
  color: #1e3038;\r
  font-size: 9px;\r
  font-weight: 800;\r
}\r
\r
.scene-door-label.out { left: 13%; bottom: 30%; }\r
.scene-door-label.in { right: 17%; bottom: 30%; }\r
\r
.scene-truck-callout {\r
  position: absolute;\r
  z-index: 11;\r
  left: 3%;\r
  bottom: 12.5%;\r
  display: flex;\r
  align-items: center;\r
  gap: 8px;\r
  min-width: 155px;\r
  padding: 7px 10px;\r
  border: 1px solid #39b4aa;\r
  border-radius: 8px;\r
  background: rgba(255, 255, 255, .95);\r
  color: #23373f;\r
  text-align: left;\r
  box-shadow: 0 7px 18px rgba(25, 73, 72, .14);\r
}\r
\r
.scene-truck-callout::after {\r
  content: "";\r
  position: absolute;\r
  left: calc(100% - 3px);\r
  top: 50%;\r
  width: 62px;\r
  height: 2px;\r
  background: #0a9d91;\r
  transform: rotate(-4deg);\r
  transform-origin: left;\r
  box-shadow: 0 0 5px rgba(10, 157, 145, .35);\r
}\r
\r
.scene-truck-callout::before {\r
  content: "";\r
  position: absolute;\r
  left: calc(100% + 55px);\r
  top: calc(50% - 5px);\r
  width: 9px;\r
  height: 9px;\r
  border-top: 2px solid #0a9d91;\r
  border-right: 2px solid #0a9d91;\r
  transform: rotate(45deg);\r
}\r
\r
.scene-truck-callout > i {\r
  width: 24px;\r
  height: 24px;\r
  flex: 0 0 24px;\r
  border-radius: 50%;\r
  background: #e4f5f3;\r
}\r
\r
.scene-truck-callout > i::before {\r
  content: "";\r
  position: absolute;\r
  width: 12px;\r
  height: 7px;\r
  margin: 7px 0 0 5px;\r
  border: 2px solid #07988c;\r
  border-radius: 2px;\r
}\r
\r
.scene-truck-callout span,\r
.scene-truck-callout strong,\r
.scene-truck-callout small {\r
  display: block;\r
}\r
\r
.scene-truck-callout strong { font-size: 9px; }\r
.scene-truck-callout small { margin-top: 2px; color: #72838a; font-size: 7px; }\r
.scene-truck-callout small b { color: #078e83; }\r
\r
.scene-truck-hit {\r
  position: absolute;\r
  z-index: 8;\r
  left: 28%;\r
  bottom: 0;\r
  width: 42%;\r
  height: 34%;\r
  border: 0;\r
  background: transparent;\r
}\r
\r
.scene-enter {\r
  position: absolute;\r
  z-index: 12;\r
  right: 11px;\r
  bottom: 9px;\r
  padding: 8px 17px;\r
  border: 1px solid rgba(255, 255, 255, .94);\r
  border-radius: 7px;\r
  background: linear-gradient(180deg, #19ad9f, #07897f);\r
  color: #fff;\r
  font-size: 10px;\r
  font-weight: 800;\r
  box-shadow: 0 6px 15px rgba(8, 137, 126, .26);\r
  transition: transform .18s, box-shadow .18s;\r
}\r
\r
.scene-enter:hover {\r
  transform: translateY(-3px);\r
  box-shadow: 0 10px 20px rgba(8, 137, 126, .31);\r
}\r
\r
.scene-enter b {\r
  margin-left: 5px;\r
  font-size: 15px;\r
}\r
\r
/* 数字运营中心：场景图全幅铺满，标题与交互层覆盖在图像上。 */\r
.scene-operations {\r
  overflow: hidden;\r
  background: #f6f9fa;\r
  border-radius: 15px;\r
  clip-path: none;\r
}\r
\r
.scene-operations::after {\r
  content: "";\r
  position: absolute;\r
  z-index: 4;\r
  inset: 0;\r
  pointer-events: none;\r
  background:\r
    linear-gradient(180deg, rgba(255, 255, 255, .98) 0, rgba(255, 255, 255, .82) 12%, transparent 27%),\r
    linear-gradient(90deg, rgba(255, 255, 255, .2), transparent 36%);\r
}\r
\r
.scene-operations > header {\r
  position: absolute;\r
  z-index: 9;\r
  left: 17px;\r
  top: 13px;\r
  pointer-events: none;\r
}\r
\r
.scene-operations h3 {\r
  font-size: 18px;\r
}\r
\r
.scene-operations header small {\r
  display: block;\r
  margin-top: 3px;\r
  color: #168f85;\r
  font: 700 7px/1 ui-monospace, monospace;\r
  letter-spacing: .14em;\r
}\r
\r
.scene-operations-stage {\r
  position: absolute;\r
  z-index: 2;\r
  inset: 0;\r
  width: 100%;\r
  height: 100%;\r
  overflow: hidden;\r
  border: 0;\r
  background: #f6f9fa;\r
}\r
\r
.scene-operations-stage > img {\r
  position: absolute;\r
  inset: 0;\r
  width: 100%;\r
  height: 100%;\r
  object-fit: cover;\r
  object-position: center 55%;\r
  pointer-events: none;\r
  transition: transform .35s;\r
}\r
\r
.scene-operations-stage:hover > img { transform: scale(1.012); }\r
\r
.scene-operations-stage > svg {\r
  position: absolute;\r
  z-index: 5;\r
  inset: 0;\r
  width: 100%;\r
  height: 100%;\r
  pointer-events: none;\r
}\r
\r
.scene-operations-stage > svg path {\r
  fill: none;\r
  stroke: #65ded4;\r
  stroke-width: 5;\r
  stroke-linecap: round;\r
  stroke-dasharray: 11 8;\r
  filter: drop-shadow(0 0 4px rgba(27, 188, 174, .62));\r
  animation: sceneFlow 2.4s linear infinite;\r
}\r
\r
.scene-operations-stage > svg circle {\r
  fill: #0ca398;\r
  stroke: rgba(255, 255, 255, .96);\r
  stroke-width: 4;\r
  filter: drop-shadow(0 0 5px rgba(11, 160, 148, .72));\r
}\r
\r
@keyframes sceneFlow {\r
  to { stroke-dashoffset: -38; }\r
}\r
\r
.scene-agent-tag {\r
  position: absolute;\r
  z-index: 7;\r
  display: flex;\r
  align-items: center;\r
  gap: 5px;\r
  padding: 5px 8px;\r
  border: 1px solid #35b6ab;\r
  border-radius: 5px;\r
  background: rgba(255, 255, 255, .96);\r
  color: #127c73;\r
  font-size: 8px;\r
  font-style: normal;\r
  font-weight: 700;\r
  box-shadow: 0 5px 13px rgba(24, 76, 73, .14);\r
  transform: translate(-50%, -50%);\r
  white-space: nowrap;\r
  cursor: pointer;\r
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;\r
}\r
\r
.scene-agent-tag:hover {\r
  z-index: 12;\r
  border-color: #07998d;\r
  box-shadow: 0 9px 20px rgba(11, 126, 117, .22);\r
  transform: translate(-50%, -50%) translateY(-3px);\r
}\r
\r
.scene-agent-tag u {\r
  width: 7px;\r
  height: 7px;\r
  border-radius: 50%;\r
  background: #23b963;\r
  box-shadow: 0 0 0 3px rgba(36, 186, 98, .13);\r
  text-decoration: none;\r
}\r
\r
.scene-agent-tag span,\r
.scene-agent-tag small { display: block; }\r
\r
.scene-agent-tag small {\r
  margin-left: 2px;\r
  padding-left: 6px;\r
  border-left: 1px solid #cde7e4;\r
  color: #6e8589;\r
  font-size: 6px;\r
  font-weight: 600;\r
}\r
\r
/* 工位铭牌：直接吸附在桌沿，不用长引导线打断环形办公室。 */\r
.scene-agent-tag.scene-deskplate {\r
  gap: 4px;\r
  padding: 4px 6px 4px 4px;\r
  border-color: rgba(31, 166, 155, .72);\r
  border-radius: 7px;\r
  background: rgba(250, 255, 255, .93);\r
  box-shadow: 0 5px 12px rgba(23, 70, 68, .13), inset 0 1px 0 #fff;\r
  transform: translate(-50%, -100%);\r
  backdrop-filter: blur(4px);\r
}\r
\r
.scene-agent-tag.scene-deskplate::after {\r
  content: "";\r
  position: absolute;\r
  left: 50%;\r
  top: 100%;\r
  width: 2px;\r
  height: 8px;\r
  border-radius: 0 0 2px 2px;\r
  background: #0b9d91;\r
  box-shadow: 0 5px 0 1px rgba(255, 255, 255, .96), 0 5px 0 3px #0b9d91;\r
  transform: translateX(-50%);\r
}\r
\r
.scene-agent-tag.scene-deskplate > i {\r
  display: grid;\r
  place-items: center;\r
  width: 20px;\r
  height: 19px;\r
  border-radius: 5px;\r
  background: linear-gradient(180deg, #22b5a8, #078b80);\r
  color: #fff;\r
  font: 800 7px/1 ui-monospace, monospace;\r
}\r
\r
.scene-agent-tag.scene-deskplate > u {\r
  width: 6px;\r
  height: 6px;\r
  margin-left: 1px;\r
  order: 3;\r
}\r
\r
.scene-agent-tag.scene-deskplate > small {\r
  width: 0;\r
  max-width: 0;\r
  margin: 0;\r
  padding: 0;\r
  overflow: hidden;\r
  border: 0;\r
  opacity: 0;\r
  transition: width .18s ease, max-width .18s ease, opacity .18s ease, padding .18s ease;\r
}\r
\r
.scene-agent-tag.scene-deskplate:hover {\r
  transform: translate(-50%, -100%) translateY(-2px);\r
}\r
\r
.scene-agent-tag.scene-deskplate:hover > small,\r
.scene-agent-tag.scene-deskplate:focus-visible > small {\r
  width: 46px;\r
  max-width: 46px;\r
  padding-left: 5px;\r
  border-left: 1px solid #cde7e4;\r
  opacity: 1;\r
}\r
\r
.scene-chief {\r
  position: absolute;\r
  z-index: 8;\r
  left: 50%;\r
  top: 58%;\r
  padding: 7px 11px;\r
  border: 1px solid #6fc9c1;\r
  border-radius: 7px;\r
  background: rgba(255, 255, 255, .97);\r
  color: #263a43;\r
  font-size: 9px;\r
  box-shadow: 0 8px 20px rgba(27, 81, 78, .2);\r
  transform: translate(-50%, -50%);\r
}\r
\r
.scene-chief small {\r
  display: block;\r
  margin-top: 2px;\r
  color: #138f84;\r
  font-size: 7px;\r
}\r
\r
.scene-operations-stage > .scene-enter {\r
  display: block;\r
}\r
\r
/* 场景运行概况：文字字号和数字层级按驾驶舱阅读距离放大。 */\r
.scene-summary {\r
  display: flex;\r
  overflow: hidden;\r
  flex-direction: column;\r
  padding: 12px 14px;\r
}\r
\r
.scene-summary > header {\r
  display: flex;\r
  align-items: center;\r
  justify-content: space-between;\r
  flex: 0 0 28px;\r
}\r
\r
.scene-summary h3 {\r
  margin: 0;\r
  color: #182a32;\r
  font-size: 19px;\r
}\r
\r
.scene-summary header button {\r
  border: 0;\r
  background: none;\r
  color: #0b8d82;\r
  font-size: 10px;\r
  font-weight: 700;\r
}\r
\r
.scene-metrics {\r
  display: grid;\r
  min-height: 0;\r
  flex: 1;\r
  grid-template-columns: repeat(3, 1fr);\r
  gap: 9px;\r
  margin-top: 6px;\r
}\r
\r
.scene-metrics > button {\r
  display: flex;\r
  align-items: center;\r
  gap: 9px;\r
  min-width: 0;\r
  padding: 9px;\r
  border: 1px solid #dbe4e7;\r
  border-radius: 11px;\r
  background: #fff;\r
  color: #34454d;\r
  text-align: left;\r
  transition: transform .18s, box-shadow .18s;\r
}\r
\r
.scene-metrics > button:hover {\r
  transform: translateY(-3px);\r
  box-shadow: 0 8px 18px rgba(38, 60, 67, .1);\r
}\r
\r
.scene-metrics > button > i {\r
  position: relative;\r
  display: block;\r
  width: 44px;\r
  height: 44px;\r
  flex: 0 0 44px;\r
  border-radius: 50%;\r
  background: #e5f5f3;\r
}\r
\r
.scene-metrics > button.m1 > i { background: #fff0ef; }\r
\r
.scene-metrics > button > i::before,\r
.scene-metrics > button > i::after {\r
  content: "";\r
  position: absolute;\r
}\r
\r
.scene-metrics > button > i.gear::before {\r
  left: 14px;\r
  top: 14px;\r
  width: 16px;\r
  height: 16px;\r
  border: 4px dotted #0d988c;\r
  border-radius: 50%;\r
}\r
\r
.scene-metrics > button > i.gear::after {\r
  left: 19px;\r
  top: 19px;\r
  width: 6px;\r
  height: 6px;\r
  border: 2px solid #0d988c;\r
  border-radius: 50%;\r
}\r
\r
.scene-metrics > button > i.alert::before {\r
  left: 13px;\r
  top: 10px;\r
  border: 10px solid transparent;\r
  border-bottom: 20px solid #e44d48;\r
}\r
\r
.scene-metrics > button > i.alert::after {\r
  content: "!";\r
  left: 20px;\r
  top: 22px;\r
  color: #fff;\r
  font: bold 12px/1 sans-serif;\r
}\r
\r
.scene-metrics > button > i.truck::before {\r
  left: 10px;\r
  top: 15px;\r
  width: 21px;\r
  height: 14px;\r
  border: 3px solid #0d988c;\r
  border-radius: 2px;\r
}\r
\r
.scene-metrics > button > i.truck::after {\r
  left: 13px;\r
  top: 29px;\r
  width: 6px;\r
  height: 6px;\r
  border: 2px solid #0d988c;\r
  border-radius: 50%;\r
  box-shadow: 15px 0 0 -2px #e6f5f3, 15px 0 0 0 #0d988c;\r
}\r
\r
.scene-metrics span > * { display: block; }\r
\r
.scene-metrics span small {\r
  color: #5c6f77;\r
  font-size: 10px;\r
}\r
\r
.scene-metrics span strong {\r
  margin-top: 2px;\r
  color: #18272f;\r
  font-size: 28px;\r
  line-height: 1.05;\r
}\r
\r
.scene-metrics span strong u {\r
  font-size: 10px;\r
  font-weight: 500;\r
  text-decoration: none;\r
}\r
\r
.scene-metrics span em {\r
  margin-top: 5px;\r
  color: #7f8d93;\r
  font-size: 9px;\r
  font-style: normal;\r
  white-space: nowrap;\r
}\r
\r
.scene-metrics span em b { color: #0c9488; }\r
.scene-summary .m1 span strong,\r
.scene-summary .m1 span em b { color: #e34945; }\r
\r
.scene-dynamic {\r
  display: grid;\r
  align-items: center;\r
  flex: 0 0 48px;\r
  grid-template-columns: 28px auto 1fr;\r
  gap: 8px;\r
  margin-top: 6px;\r
  padding: 7px 10px;\r
  border: 1px solid #dbe4e7;\r
  border-radius: 10px;\r
  background: #fbfcfc;\r
}\r
\r
.scene-dynamic > i {\r
  position: relative;\r
  width: 28px;\r
  height: 28px;\r
  border-radius: 50%;\r
  background: #0e9a8e;\r
}\r
\r
.scene-dynamic > i::after {\r
  content: "";\r
  position: absolute;\r
  left: 6px;\r
  right: 6px;\r
  top: 13px;\r
  height: 2px;\r
  background: linear-gradient(90deg, transparent 0 8%, #fff 8% 25%, transparent 25% 39%, #fff 39% 59%, transparent 59% 72%, #fff 72%);\r
}\r
\r
.scene-dynamic > b {\r
  font-size: 10px;\r
  white-space: nowrap;\r
}\r
\r
.scene-dynamic p {\r
  margin: 0;\r
  color: #64767e;\r
  font-size: 10px;\r
  line-height: 1.5;\r
}\r
\r
.scene-dynamic strong { color: #0c9488; }\r
\r
/* 车间二级页。 */\r
.scene-detail-head {\r
  display: flex;\r
  align-items: center;\r
  justify-content: space-between;\r
  margin-bottom: 12px;\r
  padding: 14px 17px;\r
  border: 1px solid #dfe6e8;\r
  border-radius: 14px;\r
  background: #fff;\r
}\r
\r
.scene-detail-head h2 { margin: 0; font-size: 20px; }\r
.scene-detail-head p { margin: 3px 0 0; color: #859299; font-size: 9px; }\r
\r
.scene-detail-head button {\r
  padding: 8px 12px;\r
  border: 1px solid #b7d7d3;\r
  border-radius: 8px;\r
  background: #fff;\r
  color: #087f75;\r
  font-size: 9px;\r
}\r
\r
.scene-detail-layout {\r
  display: grid;\r
  grid-template-columns: 210px minmax(0, 1fr);\r
  gap: 12px;\r
}\r
\r
.scene-detail-layout > aside {\r
  padding: 14px;\r
  border: 1px solid #dfe6e8;\r
  border-radius: 14px;\r
  background: #fff;\r
}\r
\r
.scene-detail-layout > aside h3 { margin: 0 0 9px; font-size: 13px; }\r
\r
.scene-detail-layout > aside button {\r
  display: grid;\r
  align-items: center;\r
  width: 100%;\r
  grid-template-columns: 29px 1fr auto;\r
  gap: 7px;\r
  padding: 8px 4px;\r
  border: 0;\r
  border-bottom: 1px solid #edf1f2;\r
  background: none;\r
  color: #344750;\r
  text-align: left;\r
}\r
\r
.scene-detail-layout > aside button:hover { background: #f3f9f8; }\r
\r
.scene-detail-layout > aside i {\r
  display: grid;\r
  place-items: center;\r
  width: 27px;\r
  height: 27px;\r
  border-radius: 7px;\r
  background: #e4f4f2;\r
  color: #0b8177;\r
  font-size: 8px;\r
  font-style: normal;\r
  font-weight: 700;\r
}\r
\r
.scene-detail-layout > aside b,\r
.scene-detail-layout > aside small { display: block; }\r
.scene-detail-layout > aside b { font-size: 8px; }\r
.scene-detail-layout > aside small { margin-top: 2px; color: #8c989f; font-size: 6px; }\r
.scene-detail-layout > aside em { color: #0f9386; font-style: normal; }\r
\r
.scene-detail-layout > .scene-factory {\r
  position: relative;\r
  inset: auto;\r
  width: auto;\r
  height: auto;\r
  min-height: 650px;\r
  overflow: hidden;\r
}\r
\r
.scene-factory.expanded .scene-zone-tag { top: 5%; }\r
\r
@media (max-width: 1100px) {\r
  .scene-zone-tag span small { display: none; }\r
  .scene-truck-callout { min-width: 140px; }\r
  .scene-truck-callout::after { width: 42px; }\r
  .scene-truck-callout::before { left: calc(100% + 35px); }\r
  .scene-metrics > button { gap: 7px; padding: 7px; }\r
  .scene-metrics > button > i { width: 40px; height: 40px; flex-basis: 40px; transform: scale(.9); }\r
}\r
\r
@media (max-width: 980px) {\r
  .scene-dashboard {\r
    display: flex;\r
    height: auto;\r
    flex-direction: column;\r
    gap: 12px;\r
  }\r
\r
  .scene-dashboard > .scene-card {\r
    position: relative;\r
    inset: auto;\r
    width: 100%;\r
    height: auto;\r
  }\r
\r
  .scene-monitor,\r
  .scene-factory { min-height: 390px; }\r
  .scene-operations { min-height: 300px; }\r
  .scene-summary { min-height: 300px; }\r
  .scene-factory:not(.expanded)::after { display: none; }\r
  .scene-factory:not(.expanded) { clip-path: none; filter: none; }\r
  .scene-factory:not(.expanded)::before { display: none; }\r
  .scene-operations { clip-path: none; }\r
\r
  .scene-detail-layout { grid-template-columns: 1fr; }\r
  .scene-detail-layout > aside {\r
    display: grid;\r
    grid-template-columns: repeat(3, 1fr);\r
    gap: 4px;\r
  }\r
  .scene-detail-layout > aside h3 { grid-column: 1 / -1; }\r
}\r
\r
@media (max-width: 680px) {\r
  .scene-metrics {\r
    flex: none;\r
    grid-template-columns: 1fr;\r
  }\r
  .scene-summary { min-height: 560px; }\r
  .scene-dynamic { height: auto; }\r
  .scene-dynamic p { white-space: normal; }\r
  .scene-detail-layout > aside { grid-template-columns: 1fr; }\r
}\r
\r
@media (prefers-reduced-motion: reduce) {\r
  .scene-operations-stage > svg path { animation: none; }\r
  .scene-operations-stage > img { transition: none; }\r
}\r
\r
/* 智能场景 · 数字办公室二级页。背景图只承载空间，交互信息全部独立。 */\r
.scene-office-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}.scene-office-kpis>button{padding:13px 16px;border:1px solid #dce7e7;border-radius:12px;background:#fff;color:#30464d;text-align:left;box-shadow:0 7px 22px rgba(39,65,69,.055)}.scene-office-kpis small,.scene-office-kpis b{display:block}.scene-office-kpis small{color:#74878c;font-size:9px}.scene-office-kpis b{margin-top:4px;color:#142a31;font-size:23px}.scene-office-kpis b i{margin-left:3px;color:#708186;font-size:9px;font-style:normal;font-weight:500}.scene-office-live{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:12px}.scene-office-live>section,.scene-office-live>aside{border:1px solid #dce7e7;border-radius:15px;background:#fff;box-shadow:0 10px 28px rgba(39,65,69,.075)}.scene-office-live>section{position:relative;min-height:625px;overflow:hidden}.scene-office-live>section>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center}.scene-office-live>section>svg{position:absolute;z-index:2;inset:0;width:100%;height:100%;pointer-events:none}.scene-office-live>section>svg path{fill:none;stroke:#35b9ad;stroke-width:4;stroke-linecap:round;stroke-dasharray:10 9;filter:drop-shadow(0 0 3px rgba(26,166,154,.4));animation:sceneFlow 2.4s linear infinite}.scene-live-agent{position:absolute;z-index:4;display:flex;align-items:center;gap:6px;min-width:118px;padding:6px 8px;border:1px solid #63c5bd;border-radius:8px;background:rgba(255,255,255,.95);color:#263d44;text-align:left;box-shadow:0 7px 16px rgba(26,75,73,.14);transform:translate(-50%,-50%)}.scene-live-agent>i{display:grid;place-items:center;width:29px;height:29px;border-radius:8px;background:#e2f5f2;color:#078c81;font-size:10px;font-style:normal;font-weight:800}.scene-live-agent b,.scene-live-agent small{display:block}.scene-live-agent b{font-size:9px}.scene-live-agent small{margin-top:2px;color:#71858a;font-size:7px}.scene-live-agent small:before{content:"";display:inline-block;width:5px;height:5px;margin-right:4px;border-radius:50%;background:#22ad70}.scene-live-agent.active{border-color:#078f84;box-shadow:0 0 0 3px rgba(8,158,145,.15),0 9px 20px rgba(20,89,84,.19)}.scene-live-chief{position:absolute;z-index:5;left:50%;top:56%;display:flex;align-items:center;gap:8px;padding:9px 12px;border:1px solid #18a89c;border-radius:10px;background:rgba(255,255,255,.97);color:#233a41;box-shadow:0 9px 23px rgba(15,104,96,.2);transform:translate(-50%,-50%)}.scene-live-chief>i{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:linear-gradient(145deg,#17ad9f,#087e75);color:#fff;font-size:9px;font-style:normal;font-weight:800}.scene-live-chief b,.scene-live-chief small{display:block}.scene-live-chief b{font-size:10px}.scene-live-chief small{margin-top:3px;color:#0b8d82;font-size:7px}.scene-office-live>aside{padding:16px}.scene-office-live>aside>header>span{display:flex;align-items:center;gap:10px;padding-bottom:14px;border-bottom:1px solid #e3ebec}.scene-office-live>aside>header b{display:grid;place-items:center;width:45px;height:45px;border-radius:13px;background:#e1f4f2;color:#078b80;font-size:18px}.scene-office-live>aside>header i{font-style:normal}.scene-office-live>aside>header strong,.scene-office-live>aside>header small{display:block}.scene-office-live>aside>header strong{font-size:14px}.scene-office-live>aside>header small{margin-top:4px;color:#1b956b;font-size:8px}.scene-office-live>aside>div{margin:15px 0;padding:12px;border:1px solid #e1e9ea;border-radius:10px;background:#f8fbfb}.scene-office-live>aside>div small{color:#788b90;font-size:8px}.scene-office-live>aside>div p{margin:6px 0 0;color:#43585e;font-size:9px;line-height:1.65}.scene-office-live>aside>section{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:14px}.scene-office-live>aside>section span{padding:10px 3px;border:1px solid #e1e9ea;border-radius:9px;text-align:center}.scene-office-live>aside>section b,.scene-office-live>aside>section small{display:block}.scene-office-live>aside>section b{font-size:17px}.scene-office-live>aside>section small{margin-top:3px;color:#7c8c90;font-size:7px}.scene-office-live>aside>button{width:100%;margin-top:7px;padding:9px;border:1px solid #a9d5d1;border-radius:8px;background:#fff;color:#087f75;font-size:9px;font-weight:700}.scene-office-live>aside>button.primary{border-color:#0b968a;background:#0b968a;color:#fff}.scene-office-bottom{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:12px;margin-top:12px}.scene-office-bottom>section,.scene-office-bottom>aside{padding:14px;border:1px solid #dce7e7;border-radius:14px;background:#fff}.scene-office-bottom header{display:flex;align-items:center;justify-content:space-between}.scene-office-bottom h3{margin:0;font-size:13px}.scene-office-bottom header>button{border:0;background:transparent;color:#0a8a80;font-size:8px}.scene-office-bottom>section>div{display:flex;align-items:stretch;gap:6px;margin-top:11px}.scene-office-bottom>section>div>button{display:flex;align-items:center;gap:7px;flex:1;padding:8px;border:1px solid #e1e9ea;border-radius:9px;background:#f8fbfb;color:#34494f;text-align:left}.scene-office-bottom>section>div>button>i{display:grid;place-items:center;width:24px;height:24px;border-radius:7px;background:#e1f3f1;color:#0a8e83;font-size:8px;font-style:normal;font-weight:800}.scene-office-bottom>section b,.scene-office-bottom>section small{display:block}.scene-office-bottom>section b{font-size:8px}.scene-office-bottom>section small{margin-top:2px;color:#7d8d91;font-size:7px}.scene-office-bottom>section em{align-self:center;color:#91a4a7;font-style:normal}.scene-office-bottom>aside>button{display:flex;justify-content:space-between;width:100%;margin-top:8px;padding:8px 9px;border:0;border-radius:8px;background:#f3f8f7;color:#395158;font-size:8px;text-align:left}.scene-office-bottom>aside>button b{color:#0a9185}\r
@media(max-width:900px){.scene-office-live,.scene-office-bottom{grid-template-columns:1fr}.scene-office-kpis{grid-template-columns:repeat(2,1fr)}.scene-office-live>section{min-height:580px}}\r
\r
/* 二级页采用可选工位：桌面是点击区域，铭牌贴在桌沿，只显示选中工位的协作线。 */\r
.scene-workstation-map{isolation:isolate}.scene-workstation{position:absolute;z-index:3;padding:0;border:1px solid transparent;border-radius:45%;background:transparent;color:#253d44;cursor:pointer;transition:background .2s ease,box-shadow .2s ease,filter .2s ease}.scene-workstation:hover{z-index:6;background:radial-gradient(ellipse at center,rgba(34,190,176,.1),rgba(34,190,176,.02) 58%,transparent 72%);box-shadow:inset 0 0 25px rgba(18,164,151,.08);filter:drop-shadow(0 5px 9px rgba(15,112,104,.1))}.scene-workstation.active{z-index:7;background:radial-gradient(ellipse at center,rgba(26,190,174,.13),rgba(26,190,174,.025) 62%,transparent 74%);box-shadow:inset 0 0 30px rgba(10,158,145,.12)}.scene-workstation-plate{position:absolute;z-index:2;left:50%;bottom:2px;display:flex;align-items:center;gap:6px;min-width:124px;padding:5px 7px 5px 5px;border:1px solid rgba(73,186,176,.76);border-radius:8px;background:rgba(253,255,255,.94);box-shadow:0 6px 14px rgba(21,72,69,.14),inset 0 1px 0 #fff;transform:translateX(-50%);backdrop-filter:blur(4px);white-space:nowrap}.scene-workstation-plate>i{display:grid;place-items:center;width:24px;height:23px;border-radius:6px;background:linear-gradient(180deg,#21b5a8,#078c81);color:#fff;font:800 8px/1 ui-monospace,monospace}.scene-workstation-plate>b{font-size:9px}.scene-workstation-plate>u{width:6px;height:6px;margin-left:auto;border-radius:50%;background:#98a8aa;box-shadow:0 0 0 3px rgba(123,145,147,.12);text-decoration:none}.scene-workstation-plate>u.busy{background:#20ad70;box-shadow:0 0 0 3px rgba(32,173,112,.13)}.scene-workstation-plate>u.error{background:#e34d50;box-shadow:0 0 0 3px rgba(227,77,80,.12)}.scene-workstation-plate>small{display:none;color:#6f8388;font-size:7px}.scene-workstation:hover .scene-workstation-plate>small,.scene-workstation.active .scene-workstation-plate>small{display:block}.scene-workstation.active .scene-workstation-plate{border-color:#078f84;box-shadow:0 0 0 3px rgba(8,158,145,.12),0 8px 18px rgba(18,92,86,.17)}.scene-active-link{z-index:2!important}.scene-active-link path{stroke-width:4!important;stroke-dasharray:9 9!important;opacity:.76}.scene-active-link circle{fill:#0a9f93;stroke:#fff;stroke-width:4;filter:drop-shadow(0 0 5px rgba(10,159,147,.58))}.scene-selected-agent{position:sticky;top:12px;align-self:start;min-height:330px}\r
\r
/* 高级 HUD：与深色显示器融合，用景深、光纤线和局部辉光表达选中状态。 */\r
.scene-hud-stage .scene-deskplate,.scene-hud-stage .scene-workstation-plate{overflow:hidden;border:1px solid rgba(71,224,214,.62);border-radius:4px;background:linear-gradient(135deg,rgba(9,34,45,.92),rgba(8,55,62,.82));color:#eefeff;box-shadow:0 7px 18px rgba(3,35,40,.28),inset 0 1px 0 rgba(183,255,247,.12),inset 3px 0 0 rgba(45,224,209,.78);clip-path:polygon(0 0,calc(100% - 8px) 0,100% 8px,100% 100%,8px 100%,0 calc(100% - 8px));backdrop-filter:blur(7px) saturate(1.2)}.scene-hud-stage .scene-deskplate::before,.scene-hud-stage .scene-workstation-plate::before{content:"";position:absolute;z-index:0;left:0;right:0;top:0;height:1px;background:linear-gradient(90deg,transparent,#79fff2 38%,transparent 82%);opacity:.7;animation:sceneHudScan 2.8s ease-in-out infinite}.scene-hud-stage .scene-deskplate>* ,.scene-hud-stage .scene-workstation-plate>*{position:relative;z-index:1}.scene-hud-stage .scene-deskplate>i,.scene-hud-stage .scene-workstation-plate>i{border:1px solid rgba(80,236,222,.42);background:rgba(42,204,191,.14);color:#79fff2;text-shadow:0 0 7px rgba(69,239,223,.62)}.scene-hud-stage .scene-deskplate>span,.scene-hud-stage .scene-workstation-plate>b{color:#f4ffff;text-shadow:0 1px 5px rgba(0,0,0,.5)}.scene-hud-stage .scene-deskplate>u,.scene-hud-stage .scene-workstation-plate>u{background:#58eadb;box-shadow:0 0 0 3px rgba(55,230,213,.12),0 0 9px rgba(70,244,227,.7)}.scene-hud-stage .scene-deskplate>small,.scene-hud-stage .scene-workstation-plate>small{color:#9bd8d4}.scene-hud-stage .scene-deskplate:hover,.scene-workstation:hover .scene-workstation-plate,.scene-workstation.active .scene-workstation-plate{border-color:rgba(91,255,240,.94);box-shadow:0 0 0 1px rgba(61,225,211,.16),0 9px 24px rgba(2,47,51,.36),0 0 18px rgba(41,218,202,.22),inset 3px 0 0 #45e7d6}.scene-workstation-map .scene-workstation:not(.active) .scene-workstation-plate{opacity:.68;filter:saturate(.72) brightness(.92)}.scene-workstation-map .scene-workstation:not(.active):hover .scene-workstation-plate{opacity:1;filter:none}.scene-deskplate.depth-far{transform:translate(-50%,-100%) scale(.88)}.scene-deskplate.depth-mid{transform:translate(-50%,-100%) scale(.96)}.scene-deskplate.depth-near{transform:translate(-50%,-100%) scale(1.04)}.scene-deskplate.depth-far:hover{transform:translate(-50%,-100%) translateY(-2px) scale(.9)}.scene-deskplate.depth-mid:hover{transform:translate(-50%,-100%) translateY(-2px) scale(.98)}.scene-deskplate.depth-near:hover{transform:translate(-50%,-100%) translateY(-2px) scale(1.06)}.scene-workstation.depth-far .scene-workstation-plate{transform:translateX(-50%) scale(.9);transform-origin:center bottom}.scene-workstation.depth-mid .scene-workstation-plate{transform:translateX(-50%) scale(.97);transform-origin:center bottom}.scene-workstation.depth-near .scene-workstation-plate{transform:translateX(-50%) scale(1.05);transform-origin:center bottom}.scene-chief-hud{border-color:rgba(65,220,207,.66)!important;background:linear-gradient(145deg,rgba(9,37,49,.94),rgba(8,73,77,.88))!important;color:#f2ffff!important;box-shadow:0 0 22px rgba(36,207,193,.2),0 10px 24px rgba(5,42,46,.27)!important;backdrop-filter:blur(8px)}.scene-chief-hud small{color:#72efe2!important}.scene-active-link path{stroke:#3ee7d5!important;stroke-width:2.5!important;stroke-dasharray:none!important;opacity:.62!important;filter:drop-shadow(0 0 5px rgba(39,222,205,.76))!important;animation:sceneHudPulse 1.9s ease-in-out infinite!important}.scene-active-link circle{fill:#5af4e4;stroke:rgba(7,56,61,.86);stroke-width:5;filter:drop-shadow(0 0 8px rgba(69,241,224,.92))}@keyframes sceneHudScan{0%,100%{transform:translateX(-35%);opacity:.2}50%{transform:translateX(35%);opacity:.9}}@keyframes sceneHudPulse{0%,100%{opacity:.38}50%{opacity:.9}}\r
\r
/* 当前协同任务：只放大卡片内部文字，不改变卡片尺寸与间距。 */\r
.scene-office-bottom>section>div>button>i{font-size:10px}.scene-office-bottom>section b{font-size:10px;line-height:1.25}.scene-office-bottom>section small{font-size:8.5px;line-height:1.25}\r
\r
/* 能力入口：只放大按钮文字与箭头，保持原卡片布局。 */\r
.scene-office-bottom>aside>button{font-size:10px;line-height:1.25}.scene-office-bottom>aside>button b{font-size:12px}\r
\r
/* 运营中心返回入口：同步放大标签载体和文字。 */\r
.scene-office-detail>.scene-detail-head>button,.scene-detail>.scene-detail-head>button{min-height:38px;padding:10px 17px;border-radius:10px;font-size:11px;font-weight:750}\r
\r
/* 大车物流标签：连接线以圆点锚定车辆，悬停时轻微浮起放大。 */\r
.scene-truck-callout{transform-origin:left center;transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}.scene-truck-callout::before{left:calc(100% + 54px);top:calc(50% - 5px);width:10px;height:10px;border:2px solid rgba(255,255,255,.96);border-radius:50%;background:#0a9d91;box-shadow:0 0 0 3px rgba(10,157,145,.18),0 0 8px rgba(10,157,145,.58);transform:none}.scene-truck-callout:hover{z-index:15;border-color:#079a8e;box-shadow:0 10px 22px rgba(18,94,88,.2);transform:translateY(-2px) scale(1.035)}\r
\r
/* 车间二级页左侧业务分区：提升标签文字的阅读尺寸。 */\r
.scene-detail-layout>aside button i{font-size:10px}.scene-detail-layout>aside button b{font-size:10px;line-height:1.3}.scene-detail-layout>aside button small{font-size:8px;line-height:1.35}.scene-detail-layout>aside button em{font-size:12px}\r
`;function k(){const s=t.useRef(null),o=x(),[p,l]=t.useState(820),b=t.useMemo(()=>{const r=new URL("/C:/Users/NEX/AppData/Local/Programs/WorkBuddy/resources/vendor/PortableGit/wbf/neo-scenes/",window.location.origin).href,e=g.replaceAll("/static/scenes/",r).replaceAll("<\/script","<\\/script");return`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>:root{--font:system-ui,"Microsoft YaHei",sans-serif}body{margin:0;background:#f4f7f8}button{font:inherit;cursor:pointer}*{box-sizing:border-box}.bridge-note{font:12px/1.8 var(--font);color:#6d7c81;padding:12px 16px;background:white;border:1px solid #e0e7e7;margin-bottom:12px;border-radius:6px} ${u}</style></head>
      <body><div class="bridge-note">原版智能场景 · 场景与工位可点击。旧版车间遥测尚未接入当前系统，场景不代表实时运行状态。</div><div id="boardBody"></div><div id="sceneNotice" class="bridge-note" hidden></div>
      <script>
      function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
      async function api(path){return path.includes('dashboard')?{}:[];}
      function send(action,value){parent.postMessage({type:'neo-scene',action,value},'*');}
      function view(value){send('navigate',value);}
      function toast(message){const n=document.getElementById('sceneNotice');n.hidden=false;n.textContent=message;}
      function setBoardTab(){send('navigate','automation');}
      ${e}
      boardSceneChat=function(){send('navigate','experts');};
      boardSceneOpenErp=function(tab){send('erp',tab);};
      const renderOriginal=renderBoardScene;
      renderBoardScene=async function(){await renderOriginal();
        document.querySelectorAll('.scene-dynamic p').forEach(n=>n.textContent='车间、设备与质检数据未接入；请进入对应业务页面查看当前记录。');
        document.querySelectorAll('.scene-office-kpis b,.scene-selected-agent section b,.scene-metrics strong').forEach(n=>n.textContent='—');
        document.querySelectorAll('.scene-office-bottom section small').forEach(n=>n.textContent='协作入口');
        document.querySelectorAll('.scene-state-pill small,.scene-zone-tag small,.scene-truck-callout small,.scene-monitor footer b,.scene-chief small,.scene-workstation-plate small,.scene-selected-agent header small').forEach(n=>n.textContent='未接入');
        document.querySelectorAll('.scene-metrics em').forEach(n=>n.textContent='状态待接入');
        document.querySelectorAll('.scene-detail-layout aside small').forEach(n=>n.textContent='进入业务模块查看');
      };
      const observer=new ResizeObserver(()=>send('resize',document.body.scrollHeight));observer.observe(document.body);renderBoardScene();
      <\/script></body></html>`},[]);return t.useEffect(()=>{const r=e=>{var c,d;if(e.source!==((c=s.current)==null?void 0:c.contentWindow)||((d=e.data)==null?void 0:d.type)!=="neo-scene")return;const{action:a,value:n}=e.data;a==="resize"&&typeof n=="number"&&Number.isFinite(n)&&l(Math.max(600,Math.min(3e3,n+16)));const i={experts:"/digital-staff",automation:"/automation",trade:"/orders",kb:"/knowledge",toolbox:"/capabilities",erp:"/erp"};a==="navigate"&&typeof n=="string"&&i[n]&&o(i[n]),a==="erp"&&o(`/erp?view=${{inventory:"stock",po:"purchases",dashboard:"dashboard"}[String(n)]||"dashboard"}`)};return window.addEventListener("message",r),()=>window.removeEventListener("message",r)},[o]),f.jsx("iframe",{ref:s,title:"数字员工协同办公室 · 原版智能场景",sandbox:"allow-scripts",srcDoc:b,style:{width:"100%",height:p,border:0,display:"block"}})}export{k as NeoSmartScene};
