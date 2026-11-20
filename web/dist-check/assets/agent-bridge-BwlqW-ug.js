const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/team-directory-CS9NIBLs.js","assets/index-Cfl01yQ-.js","assets/index-Bput0GBX.css"])))=>i.map(i=>d[i]);
import{c as l,ab as r}from"./index-Cfl01yQ-.js";import{b as g}from"./summon-card-DPh5H8Zc.js";const d={"followup-notes":"跟进纪要","solution-draft":"落地方案初稿","sales-script":"沟通话术","quote-draft":"报价初稿","impl-plan":"项目实施计划","delivery-doc":"交付文档","match-proposal":"方案匹配分析","customer-research":"客户工商背调","intent-assess":"意向评估","website-plan":"建站与 SEO/GEO 规划"};function h(t){return d[t]??t}async function w(t,a,n){const e=l.getState();e.currentGroup||await e.loadGroups();const s=l.getState().currentGroup;if(!s)return!1;let _="";if(n!=null&&n.roleId)try{const{fetchRoleInsights:f}=await r(async()=>{const{fetchRoleInsights:i}=await import("./team-directory-CS9NIBLs.js");return{fetchRoleInsights:i}},__vite__mapDeps([0,1,2])),$=await f(n.roleId,"adopted");$.insights.length>0&&(_=`

【我在实际任务中沉淀的经验】
`+$.insights.map(i=>`- ${i.content}`).join(`
`))}catch{}const o=`【${d[t]}】请基于以下业务信息完成任务，结果可直接用于对外输出：

`+a+_,p=n?g({kind:"employee",title:n.title,subtitle:n.subtitle,members:[{name:n.title,title:n.subtitle||"",...n.avatar?{avatar:n.avatar}:{}}]},o):o;return l.getState().sendMessage(s,p)}function k(t){var n;return[`客户名称：${t.name}`,t.company_type&&`企业类型：${t.company_type}`,t.industry&&`所属行业：${t.industry}`,t.region&&`所在地：${t.region}`,t.contact_name&&`联系人：${t.contact_name}（${t.contact_title||"职务未知"}，${t.contact_phone||"电话未知"}）`,t.source&&`客户来源：${t.source}`,t.stage&&`跟进阶段：${t.stage}`,t.intent_product&&`意向产品：${t.intent_product}`,t.budget_estimate&&`预算预估：${t.budget_estimate}`,t.key_requirements&&`关键需求：
${t.key_requirements}`,t.follow_up_records&&`历史跟进记录：
${t.follow_up_records}`,t.next_follow_up_at&&`下次跟进时间：${t.next_follow_up_at}`,((n=t.tags)==null?void 0:n.length)&&`标签：${t.tags.join("、")}`,t.lifecycle_stage&&`生命周期阶段：${t.lifecycle_stage}`,t.business_profile&&`工商背调：${t.business_profile}`,t.risk_notes_360&&`需求卡点：${t.risk_notes_360}`,t.competitor_info&&`竞品信息：${t.competitor_info}`,t.intent_level&&`当前意向等级：${t.intent_level}`,typeof t.deal_probability=="number"&&`当前成交概率评估：${t.deal_probability}%`].filter(Boolean).join(`
`)}function v(t){var n;return[`项目名称：${t.name}`,t.customer_name&&`关联客户：${t.customer_name}`,t.stage&&`项目阶段：${t.stage}`,t.owner_person&&`负责人：${t.owner_person}`,(t.plan_start||t.plan_end)&&`计划周期：${t.plan_start||"?"} ~ ${t.plan_end||"?"}`,t.status&&`项目状态：${t.status}`,t.deliverables&&`交付内容：
${t.deliverables}`,t.acceptance_milestones&&`验收节点：
${t.acceptance_milestones}`,t.risk_notes&&`风险备注：${t.risk_notes}`,((n=t.task_list)==null?void 0:n.length)&&`任务清单：
${t.task_list.map(e=>`- ${e}`).join(`
`)}`].filter(Boolean).join(`
`)}export{k as c,w as i,v as p,h as t};
