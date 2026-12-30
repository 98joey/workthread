// One model for the glance, detail sheet, reply and handoff. Missing evidence is never success.
function serviceState(row){
  const c=row.check
  if(c?.state==='confirmation'){
    const env={test:'测试',staging:'预发',production:'生产'}[c.environment]
    return (env||'')+'部署待确认'
  }
  if(c?.state==='pipeline'&&c.environment==='test')
    return '测试流水线'+({success:'成功',failed:'失败'}[c.result]||'待核实')
  if(c?.state==='version')return '制品已匹配'
  if(row.mr?.state==='merged')return 'MR 已合入'
  if(row.mr?.state==='opened')return 'MR 待合入'
  return row.branch?'发布进度待核实':'待核对版本'
}
function sampleCase(text){
  const matches=[...text.matchAll(/(?:^|[^a-z0-9_])case\s*([0-9]+)(?![a-z0-9_]|\s*[.,，、/~-]\s*[0-9])/gi)]
  return matches.length===1?matches[0][1]:null
}
function clearedSamples(gates,tasks,{qaOwnerIds,workflowIncomplete}){
  const cleared=new Set()
  if(workflowIncomplete||!Array.isArray(qaOwnerIds)||!qaOwnerIds.length)return cleared
  // Null marks an ambiguous plan line. Only older plans omitted caseId entirely.
  const samples=gates.filter(g=>g.role==='QA').map(g=>({
    gate:g,id:g.caseId===undefined?sampleCase(g.label):g.caseId
  }))
  const receipts=tasks.filter(t=>/留样/.test(t.name)).map(t=>({task:t,id:sampleCase(t.name)}))
  for(const {gate,id} of samples){
    if(!id||samples.filter(g=>g.id===id).length!==1)continue
    const matches=receipts.filter(r=>r.id===id)
    if(matches.length!==1)continue
    const {done,ownerIds}=matches[0].task
    if(done===true&&Array.isArray(ownerIds)&&ownerIds.some(k=>typeof k==='string'&&k.trim()&&qaOwnerIds.includes(k)))
      cleared.add(gate)
  }
  return cleared
}
function byRisk(a,b){return (b.priority||0)-(a.priority||0)}
export function deliveryView(item,pack={}){
  const inv=pack.inventory||{},observed=inv.observed||{},exp=inv.expected||{}
  const roles=item.roles||[],tasks=item.tasks||[]
  const services=(inv.services||[]).map(r=>({...r,state:serviceState(r)}))
  const add=(name,via)=>{
    if(!name||services.some(v=>v.name===name))return
    services.push({name,via,state:'待核对版本'})
  }
  for(const name of item.apps||[])add(name,'Meegle')
  for(const f of pack.git?.facts||[])if(f.repo||f.ref?.includes(' · ')){
    const name=f.repo||f.ref.split(' · ')[0]
    if(name!=='Git')add(name,'关联提交')
  }
  for(const f of pack.release?.facts||[])add(f.component,'部署记录')
  const gates=[]
  for(const s of services){
    s.priority=s.check?.result==='failed'?1:0
    const receipts=(pack.release?.facts||[]).filter(r=>r.component===s.name&&r.environment==='production')
      .sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))
    const last=receipts[0]
    if(last){
      const state=receipts.some(r=>Date.parse(r.at)===Date.parse(last.at)&&r.state!==last.state)?'unknown':last.state
      s.production=({success:'成功',failed:'失败',rolled_back:'已回滚',pending:'未完成'})[state]||'待核实'
      s.receipt=last.at
      const priority=state==='rolled_back'?3:state==='failed'?2:0
      s.priority=Math.max(s.priority,priority)
      if(state!=='success')gates.push({label:s.name+' 的生产部署'+s.production,via:'生产回执',hard:priority>0,priority})
    }
    if(s.check?.result==='failed')gates.push({label:s.name+' 的测试流水线失败',via:'Ark',hard:true,priority:1})
  }
  services.sort(byRisk)
  const qa=roles.find(([role])=>/^QA$|测试负责人/i.test(role))?.[1]||[]
  const cleared=clearedSamples(inv.gates||[],tasks,item)
  for(const g of inv.gates||[]){
    if(cleared.has(g))continue
    gates.push({...g,via:'方案第 '+g.line+' 行',owner:g.role==='QA'?qa.join('、'):''})
  }
  for(const task of tasks.filter(t=>!t.done&&/阻塞|卡点|前置条件/.test(t.name)))
    gates.push({label:task.name,owner:task.owners.join('、'),via:'Meegle 待办'})
  for(const s of services.filter(s=>s.check?.state==='confirmation'))
    gates.push({label:s.name+' · '+s.state,via:s.check.platform,service:s.name})
  if(item.actual&&!['已完成','已上线'].includes(item.status))
    gates.unshift({label:'实际上线日期与流程状态不一致',via:'Meegle'})
  gates.sort(byRisk)
  const configs=(inv.configs||[]).map(c=>{
    let result=''
    if(/数据源/.test(c.label)){
      result=[exp.create&&observed.created!=null?'新建项已找到 '+observed.created+'/'+exp.create:'',
              exp.existing&&observed.existing!=null?'调整项已找到 '+observed.existing+'/'+exp.existing:''].filter(Boolean).join('，')
    }else if(/aPaaS|低代码/i.test(c.label)&&exp.pages===1&&observed.pageVersion!=null){
      result='发布版 v'+observed.pageVersion+(exp.baseline?'，方案基线 v'+exp.baseline:'')
      if(exp.fields&&observed.pageFields!=null)result+='。展示字段引用 '+observed.pageFields+'/'+(exp.fields-(exp.hidden||0))
    }else if(/表单|工单|线索单/.test(c.label)&&observed.forms!=null&&exp.forms){
      result='已读 '+observed.forms+'/'+exp.forms+' 张表单'
      if(exp.fields&&observed.formFields!=null)result+='，合计找到 '+observed.formFields+'/'+exp.fields+' 个新增字段'
    }
    return {...c,result}
  })
  const configTasks=tasks.filter(t=>/工单|数据源|配置|开关|表单/.test(t.name))
  const completed=services.filter(s=>s.production==='成功').length
  const success=services.filter(s=>s.check?.result==='success'&&s.check.environment==='test').length
  const pending=services.filter(s=>s.check?.state==='confirmation')
  const overview=[success?success+' 条测试流水线成功':'',pending.map(s=>s.state).filter((v,i,a)=>a.indexOf(v)===i).join('、')].filter(Boolean).join(' · ')
  const next=gates[0]?.label||tasks.find(t=>!t.done&&t.owners.includes('我'))?.name||
     tasks.find(t=>!t.done)?.name||'核对交付范围与发布回执'
  return {services,configs,configTasks,tasks,roles,gates,next,overview,completed,success,steps:inv.steps||[],
    expected:exp,observed,source:inv.source,checked:inv.checked,environment:inv.environment,limited:inv.limited}
}
