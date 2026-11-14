/* 老板驾驶舱 · 智能场景。3D 素材只承载空间；标签、卡片、数字和交互全部为 DOM。 */
var boardSceneDetail='',boardSceneCache=null,boardSceneAgent='';

async function renderBoardScene(){
  const box=document.getElementById('boardBody');if(!box)return;
  box.innerHTML='<div class="scene-loading"><span></span><b>正在连接智能场景</b><small>同步设备、采购、生产、质量与物流数据</small></div>';
  const safe=async(url,fallback)=>{try{return await api(url);}catch(e){return fallback;}};
  if(!boardSceneCache){
    const [erp,orders,roster]=await Promise.all([safe('/api/erp/dashboard',{}),safe('/api/orders',[]),safe('/api/workbench/roster',[])]);
    boardSceneCache={erp:erp||{},orders:orders||[],roster:roster||[]};
  }
  if(boardSceneDetail==='factory')return _boardSceneDetail(box,boardSceneCache);
  if(boardSceneDetail==='operations')return _boardSceneOperationsDetail(box,boardSceneCache);
  _boardSceneOverview(box,boardSceneCache);
}
function boardSceneRefresh(){boardSceneCache=null;renderBoardScene();}
function boardSceneOpenFactory(){boardSceneDetail='factory';renderBoardScene();}
function boardSceneCloseFactory(){boardSceneDetail='';renderBoardScene();}
function boardSceneOpenOperations(){boardSceneDetail='operations';renderBoardScene();}
function boardSceneSelectAgent(id){boardSceneAgent=id;renderBoardScene();}
function boardSceneChat(id){const a=(boardSceneCache&&boardSceneCache.roster||[]).find(x=>x.agent_id===id);if(typeof openBusinessExpert==='function')return openBusinessExpert(id,(a&&a.desc)||'请汇报当前工作，并协助处理相关业务。');view('experts');}
function boardSceneOpenErp(tab){if(typeof erpTab!=='undefined')erpTab=tab||'dashboard';view('erp');}
function boardSceneOpenLogistics(){view('trade');}

// "待出运"这个数字直接从 orders 数据里数——
// producing(生产中，快出运)+shipped(已发货未送达) 这两个状态算"物流出运环节"，不再依赖
// 已经删除的 /api/trade/workbench 聚合接口，避免这张卡片永远显示假的0。
function _sceneStats(data){
  const d=data.erp||{},orders=data.orders||[],wo=d.wo_status_counts||{},eq=d.equipment_status_counts||{};
  const activeWo=Object.entries(wo).filter(([s])=>!['completed','cancelled'].includes(s)).reduce((n,[,v])=>n+(v||0),0);
  const running=(eq.running||0)+(eq.busy||0),tracking=orders.filter(o=>o.tracking_no||['shipped','in_transit'].includes(o.status)).length;
  const shipping=orders.filter(o=>['producing','shipped'].includes(o.status)).length;
  return {equipment:d.equipment_total||0,running,exceptions:(d.low_stock_count||0)+(d.mrp_shortfall_count||0)+(d.open_qc_count||0),incoming:d.open_po_count||0,shipping,tracking,activeWo,inventory:d.inventory_item_count||0,qc:d.open_qc_count||0};
}

function _sceneMonitor(data){
  const s=_sceneStats(data);
  return `<section class="scene-card scene-monitor"><i class="scene-monitor-energy"></i><i class="scene-monitor-rail left"></i><i class="scene-monitor-rail right"></i><i class="scene-monitor-corner c1"></i><i class="scene-monitor-corner c2"></i><i class="scene-monitor-corner c3"></i><i class="scene-monitor-corner c4"></i><i class="scene-screw s1"></i><i class="scene-screw s2"></i><i class="scene-screw s3"></i><i class="scene-screw s4"></i><div class="scene-monitor-inner"><header><h3>监控中心 <em>（预留）</em></h3><button onclick="toast('监控接入空间已预留，可绑定车间摄像头','ok')">ⓘ</button></header><div class="scene-camera-state"><span class="camera-icon"></span><b>摄像头状态</b><i></i><small>离线 0 / 总数 0</small></div><div class="scene-camera-grid">${[1,2,3,4].map(i=>`<button onclick="toast('CAM ${String(i).padStart(2,'0')} 暂未接入','ok')"><small>CAM ${String(i).padStart(2,'0')}</small><span></span><b>暂无画面</b></button>`).join('')}</div><footer><span><i></i>设备异常 <b>${s.exceptions}</b></span><span><i></i>运行设备 <b>${s.running}</b></span></footer></div></section>`;
}

function _sceneFactory(data,expanded){
  const s=_sceneStats(data);
  const zones=[['A','原料仓储',s.inventory+' 项物料','inventory',85],['B','生产加工',s.activeWo+' 张工单','wo',67],['C','质量检验',s.qc+' 项待检','qc',46],['D','成品仓储',s.shipping+' 项待出运','inventory',23]];
  return `<section class="scene-card scene-factory ${expanded?'expanded':''}"><header><div><h3>智能车间</h3><small>采购、仓储、生产、质量和出运的实时业务映射</small></div></header><div class="scene-factory-stage"><img src="/static/scenes/intelligent-factory-generated.jpg" alt="智能车间三维场景">${zones.map(z=>`<button class="scene-zone-tag" style="left:${z[4]}%" onclick="boardSceneOpenErp('${z[3]}')"><i>${z[0]}</i><span><b>${z[1]}</b><small>${z[2]}</small></span><em></em></button>`).join('')}<button class="scene-state-pill equipment" onclick="boardSceneOpenErp('equipment')"><i></i>设备运行 <small>${s.running}/${s.equipment} 台</small></button><button class="scene-state-pill logistics" onclick="boardSceneOpenLogistics()"><i></i>物流出库 <small>${s.shipping} 项</small></button><button class="scene-door-label out" onclick="boardSceneOpenLogistics()">出货区</button><button class="scene-door-label in" onclick="boardSceneOpenErp('po')">进货区</button><button class="scene-truck-callout" onclick="boardSceneOpenLogistics()"><i></i><span><strong>装车与物流跟踪</strong><small>待装车 <b>${s.shipping}</b> 单　运输中 <b>${s.tracking}</b> 单</small></span></button><button class="scene-truck-hit" onclick="boardSceneOpenLogistics()" aria-label="查看装车与物流"></button><button class="scene-enter" onclick="${expanded?'boardSceneCloseFactory()':'boardSceneOpenFactory()'}">${expanded?'返回总览':'进入车间'} <b>›</b></button></div></section>`;
}

function _sceneOperations(data){
  const s=_sceneStats(data);
  const tags=[
    ['获客 Agent','customer_dev',24,28],['客户开发 Agent','biz_communication',76,28],
    ['智能报价 Agent','inquiry_quote',19,54],['财务 Agent','finance',81,54],
    ['仓储 Agent','operations',23,84],['发货 Agent','order_fulfillment',77,84]
  ];
  return `<section class="scene-card scene-operations"><header><div><h3>数字运营中心</h3><small>AI TEAM OPERATIONS</small></div></header><div class="scene-operations-stage scene-hud-stage"><img src="/static/scenes/digital-operations-generated.jpg" alt="数字员工运营中心三维场景">${tags.map((t,i)=>`<button class="scene-agent-tag scene-deskplate depth-${i<2?'far':i<4?'mid':'near'}" style="left:${t[2]}%;top:${t[3]}%" onclick="event.stopPropagation();boardSceneChat('${t[1]}')"><i>${String(i+1).padStart(2,'0')}</i><span>${t[0]}</span><u></u><small>进入协作</small></button>`).join('')}<button class="scene-chief scene-chief-hud" onclick="event.stopPropagation();boardSceneOpenOperations()">运营中枢<small>${s.activeWo+s.incoming} 项任务协同中</small></button><button class="scene-enter" onclick="boardSceneOpenOperations()">进入运营中心 <b>›</b></button></div></section>`;
}

function _sceneSummary(data){
  const s=_sceneStats(data),stopped=Math.max(0,s.equipment-s.running);
  const cards=[['gear','运行设备',s.running,'台',`正常 <b>${s.running}</b>　停机 ${stopped}`,"boardSceneOpenErp('equipment')"],['alert','待处理异常',s.exceptions,'项',`紧急 <b>${Math.min(2,s.exceptions)}</b>　一般 ${Math.max(0,s.exceptions-2)}`,"boardSceneOpenErp('dashboard')"],['truck','今日出入库',s.incoming+s.shipping,'单',`出库 <b>${s.shipping}</b>　入库 ${s.incoming}`,"boardSceneOpenLogistics()"]];
  return `<section class="scene-card scene-summary"><header><h3>场景运行概况</h3><button onclick="boardSceneRefresh()">刷新数据</button></header><div class="scene-metrics">${cards.map((c,i)=>`<button class="m${i}" onclick="${c[5]}"><i class="${c[0]}"></i><span><small>${c[1]}</small><strong>${c[2]} <u>${c[3]}</u></strong><em>${c[4]}</em></span></button>`).join('')}</div><div class="scene-dynamic"><i></i><b>跨场景动态：</b><p>车间设备运行稳定，原料库存充足，<strong>${s.activeWo}</strong> 个订单正在生产，预计今日 <strong>18:00</strong> 完成 <strong>${s.shipping}</strong> 个订单出库。</p></div></section>`;
}

function _boardSceneOverview(box,data){box.innerHTML=`<div class="scene-root"><svg class="scene-clip-defs" width="0" height="0" aria-hidden="true"><defs><clipPath id="sceneFactorySmoothNotch" clipPathUnits="objectBoundingBox"><path d="M0 0H1V1H.235C.217 1 .203 .985 .203 .967V.915C.203 .901 .192 .89 .178 .89H0Z"/></clipPath></defs></svg><div class="scene-dashboard">${_sceneMonitor(data)}${_sceneFactory(data,false)}${_sceneOperations(data)}${_sceneSummary(data)}</div></div>`;}
function _boardSceneDetail(box,data){
  const s=_sceneStats(data);
  box.innerHTML=`<div class="scene-root scene-detail"><header class="scene-detail-head"><div><h2>智能车间透视</h2><p>点击区域进入 ERP 对应功能</p></div><button onclick="boardSceneCloseFactory()">返回智能场景</button></header><div class="scene-detail-layout"><aside><h3>车间业务分区</h3>${[['A','原料仓储','inventory',s.inventory+' 项物料'],['B','生产加工','wo',s.activeWo+' 张工单'],['C','质量检验','qc',s.qc+' 项待检'],['D','成品仓储','inventory',s.shipping+' 项待出运'],['E','设备运行','equipment',s.running+'/'+s.equipment+' 台运行']].map(x=>`<button onclick="boardSceneOpenErp('${x[2]}')"><i>${x[0]}</i><span><b>${x[1]}</b><small>${x[3]}</small></span><em>›</em></button>`).join('')}<button onclick="boardSceneOpenLogistics()"><i>F</i><span><b>装车与出运</b><small>${s.tracking} 单运输中</small></span><em>›</em></button></aside>${_sceneFactory(data,true)}</div></div>`;
}

function _boardSceneOperationsDetail(box,data){
  const defaults=[['customer_dev','获客 Agent','客','全球市场搜索、潜在客户发现、企业筛选与客户信息收集'],['biz_communication','客户开发 Agent','邮','客户分析、开发信生成、个性化邮件与触达跟进'],['inquiry_quote','智能报价 Agent','价','询盘解析、产品匹配、成本利润核算与自动报价'],['finance','财务 Agent','财','订单金额、收款、应收账款、成本与利润分析'],['operations','仓储 Agent','仓','库存查询、库存锁定、备货与出库管理'],['order_fulfillment','发货 Agent','运','物流匹配、运费计算、装箱、发货与物流追踪']];
  const source=data.roster||[],group={inquiry_quote:'customer_dev',order_fulfillment:'operations'},agents=defaults.map(d=>{const live=source.find(x=>x.agent_id===(group[d[0]]||d[0]))||{};return{agent_id:d[0],name:d[1],icon:d[2],desc:d[3],status:live.status||'idle',today_count:live.today_count||0,today_pending:live.today_pending||0,today_error:live.today_error||0};});
  const selected=agents.find(x=>x.agent_id===boardSceneAgent)||agents[0];boardSceneAgent=selected.agent_id;
  const spots=[[9,8,32,25,25,33],[59,8,32,25,75,33],[0,34,26,23,13,57],[74,34,26,23,87,57],[1,63,29,32,15,89],[70,63,29,32,85,89]],activeSpot=spots[agents.indexOf(selected)],done=source.reduce((n,a)=>n+(a.today_count||0),0),pending=source.reduce((n,a)=>n+(a.today_pending||0),0);
  const status=a=>a.today_error?'异常':a.status==='busy'?'正在工作':a.today_pending?'有待处理':'待命';
  box.innerHTML=`<div class="scene-root scene-office-detail"><header class="scene-detail-head"><div><h2>数字运营中心</h2><p>数字办公室放大视图 · 点击任意工位，右侧查看职责、状态与任务</p></div><button onclick="boardSceneCloseFactory()">返回智能场景</button></header><div class="scene-office-kpis"><button onclick="view('experts')"><small>在线专家</small><b>${agents.filter(a=>a.status==='busy').length}<i>位</i></b></button><button onclick="setBoardTab('ai')"><small>执行中任务</small><b>${pending}<i>项</i></b></button><button onclick="setBoardTab('ai')"><small>今日完成</small><b>${done}<i>项</i></b></button><button onclick="view('automation')"><small>自动化流程</small><b>6<i>条</i></b></button></div><div class="scene-office-live"><section class="scene-workstation-map scene-hud-stage"><img src="/static/scenes/digital-operations-generated.jpg" alt="数字运营中心放大场景"><svg class="scene-active-link" viewBox="0 0 1000 620" preserveAspectRatio="none" aria-hidden="true"><path d="M500 350 Q${activeSpot[4]*10} ${activeSpot[5]*6.2} ${activeSpot[4]*10} ${activeSpot[5]*6.2}"/><circle cx="${activeSpot[4]*10}" cy="${activeSpot[5]*6.2}" r="7"/></svg>${agents.map((a,i)=>`<button class="scene-workstation depth-${i<2?'far':i<4?'mid':'near'} ${a.agent_id===selected.agent_id?'active':''}" style="left:${spots[i][0]}%;top:${spots[i][1]}%;width:${spots[i][2]}%;height:${spots[i][3]}%" onclick="boardSceneSelectAgent('${a.agent_id}')" aria-label="选择${esc(a.name)}工位"><span class="scene-workstation-plate"><i>${String(i+1).padStart(2,'0')}</i><b>${esc(a.name)}</b><u class="${a.today_error?'error':a.status==='busy'?'busy':''}"></u><small>${status(a)} · 完成 ${a.today_count||0}</small></span></button>`).join('')}<button class="scene-live-chief scene-chief-hud" onclick="boardSceneChat('${selected.agent_id}')"><i>AI</i><span><b>运营中枢</b><small>正在协调 ${esc(selected.name)}</small></span></button></section><aside class="scene-selected-agent"><header><span><b>${selected.icon||'AI'}</b><i><strong>${esc(selected.name)}</strong><small>${status(selected)}</small></i></span></header><div><small>当前职责</small><p>${esc(selected.desc||'跨部门业务协同与智能任务执行')}</p></div><section><span><b>${selected.today_count||0}</b><small>今日完成</small></span><span><b>${selected.today_pending||0}</b><small>等待处理</small></span><span><b>${selected.today_error||0}</b><small>异常</small></span></section><button class="primary" onclick="boardSceneChat('${selected.agent_id}')">开始对话</button><button onclick="setBoardTab('ai')">查看全部任务</button></aside></div><div class="scene-office-bottom"><section><header><h3>当前协同任务</h3><button onclick="setBoardTab('ai')">查看全部</button></header><div>${[['客户洞察','customer_dev'],['邮件触达','customer_dev'],['生成报价','finance'],['订单履约','operations']].map((x,i)=>`<button onclick="boardSceneChat('${x[1]}')"><i>${i+1}</i><span><b>${x[0]}</b><small>${i<3?'自动执行中':'待确认'}</small></span></button>`).join('<em>›</em>')}</div></section><aside><h3>能力入口</h3><button onclick="view('kb')">企业知识库 <b>›</b></button><button onclick="view('toolbox')">AI 工具箱 <b>›</b></button><button onclick="view('automation')">自动化任务 <b>›</b></button></aside></div></div>`;
}
