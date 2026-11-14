import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import originalScript from '../legacy/board-scene.js?raw';
import originalStyle from '../legacy/board-scene.css?raw';

// Original scene is isolated in a sandboxed frame: its global styles and legacy
// event handlers never touch React or the classic interface. Only navigation and
// resize messages are accepted. Unsupported old ERP telemetry is clearly marked.
export function NeoSmartScene() {
  const frame = useRef<HTMLIFrameElement>(null);
  const navigate = useNavigate();
  const [height, setHeight] = useState(820);
  const srcDoc = useMemo(() => {
    const assetBase = new URL(`${import.meta.env.BASE_URL}neo-scenes/`, window.location.origin).href;
    const script = originalScript.replaceAll('/static/scenes/', assetBase).replaceAll('</script', '<\\/script');
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>:root{--font:system-ui,"Microsoft YaHei",sans-serif}body{margin:0;background:#f4f7f8}button{font:inherit;cursor:pointer}*{box-sizing:border-box}.bridge-note{font:12px/1.8 var(--font);color:#6d7c81;padding:12px 16px;background:white;border:1px solid #e0e7e7;margin-bottom:12px;border-radius:6px} ${originalStyle}</style></head>
      <body><div class="bridge-note">原版智能场景 · 场景与工位可点击。旧版车间遥测尚未接入当前系统，场景不代表实时运行状态。</div><div id="boardBody"></div><div id="sceneNotice" class="bridge-note" hidden></div>
      <script>
      function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
      async function api(path){return path.includes('dashboard')?{}:[];}
      function send(action,value){parent.postMessage({type:'neo-scene',action,value},'*');}
      function view(value){send('navigate',value);}
      function toast(message){const n=document.getElementById('sceneNotice');n.hidden=false;n.textContent=message;}
      function setBoardTab(){send('navigate','automation');}
      ${script}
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
      </script></body></html>`;
  }, []);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'neo-scene') return;
      const { action, value } = event.data;
      if (action === 'resize' && typeof value === 'number' && Number.isFinite(value)) setHeight(Math.max(600, Math.min(3000, value + 16)));
      const routes: Record<string,string> = { experts: '/digital-staff', automation: '/automation', trade: '/orders', kb: '/knowledge', toolbox: '/capabilities', erp: '/erp' };
      if (action === 'navigate' && typeof value === 'string' && routes[value]) navigate(routes[value]);
      if (action === 'erp') {
        const tabs: Record<string,string> = { inventory: 'stock', po: 'purchases', dashboard: 'dashboard' };
        navigate(`/erp?view=${tabs[String(value)] || 'dashboard'}`);
      }
    };
    window.addEventListener('message', onMessage); return () => window.removeEventListener('message', onMessage);
  }, [navigate]);
  return <iframe ref={frame} title="数字员工协同办公室 · 原版智能场景" sandbox="allow-scripts" srcDoc={srcDoc} style={{ width: '100%', height, border: 0, display: 'block' }} />;
}
