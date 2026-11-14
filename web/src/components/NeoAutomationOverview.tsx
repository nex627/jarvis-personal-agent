import { NeoMetricStrip } from './common/NeoModuleNav';
import type { AutomationKpis, AutomationRun, ApprovalItem } from '../services/automation-demo';

export function NeoAutomationOverview({ kpis, failed, approvals, recent, runCount, onTab, onRun, onApproval }: {
  kpis: AutomationKpis; failed: AutomationRun[]; approvals: ApprovalItem[]; recent: AutomationRun[];
  runCount: number; onTab: (key: string) => void; onRun: (run: AutomationRun) => void; onApproval: (approval: ApprovalItem) => void;
}) {
  return <div className="nb-automation-overview">
    <NeoMetricStrip items={[
      {label:'运行中',value:kpis.running,note:`已暂停 ${kpis.paused} 个`,onClick:()=>onTab('running')},
      {label:'可见运行记录',value:runCount,note:'当前已加载的运行记录',onClick:()=>onTab('runs')},
      {label:'等待确认',value:kpis.pendingApprovals,note:'查看后再决定是否批准',onClick:()=>onTab('approvals')},
      {label:'近期失败',value:kpis.failedRecent,note:`平均成功率 ${kpis.avgSuccessRate}%`,onClick:()=>onTab('runs')},
    ]} />
    <div className="nb-automation-workspace">
      <div className="nb-queue-stack"><section className="nb-operation-panel"><header><div><h2>等待你的确认</h2><p>保留原有审批流程，不自动批准。</p></div><button onClick={()=>onTab('approvals')}>全部待确认 →</button></header>
        {approvals.map((item)=><button className="nb-action-row" key={item.id} onClick={()=>onApproval(item)}><span className="nb-state-dot"/><span><strong>{item.title}</strong><small>{item.kind}</small></span><em>查看 →</em></button>)}
        {!approvals.length&&<p className="nb-empty">暂无待确认事项</p>}
      </section><section className="nb-operation-panel"><header><div><h2>需要排查的运行</h2><p>查看失败原因与执行步骤。</p></div><span className="nb-count">{failed.length}</span></header>
        {failed.map((run)=><button className="nb-action-row" key={run.id} onClick={()=>onRun(run)}><span className="nb-state-dot is-warning"/><span><strong>{run.automationName}</strong><small>{run.failureReason || '请查看运行详情'}</small></span><em>详情 →</em></button>)}
        {!failed.length&&<p className="nb-empty">近期没有失败运行</p>}
      </section></div>
      <section className="nb-operation-panel"><header><div><h2>运行时间线</h2><p>最近执行记录</p></div><button onClick={()=>onTab('runs')}>全部历史 →</button></header>
        {recent.map((run)=><button className="nb-run-row" key={run.id} onClick={()=>onRun(run)}><time>{run.startedAt}</time><strong>{run.automationName}</strong><small>{run.trigger} · {run.objectSummary}</small><span className={run.status==='失败'?'nb-status is-warning':'nb-status'}>{run.status}</span></button>)}
        {!recent.length&&<p className="nb-empty">暂无运行记录</p>}
      </section>
    </div>
  </div>;
}
