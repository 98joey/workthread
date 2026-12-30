// A group name is evidence for a candidate only. Never use the open task as a default.
const norm=v=>String(v||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\d]+/gu,'')
function terms(item){
  return (item.title.normalize('NFKC').match(/[a-zA-Z][a-zA-Z0-9]{2,}|[\u3400-\u9fff]{4,}/g)||[])
    .map(norm).filter(t=>!['需求','前端开发','技术改造','功能优化','项目管理','研发需求'].includes(t))
}
export function associate(msg,items,sprint){
  if(!msg||msg.blocked)return {why:'原文需要回飞书核对'}
  const body=norm(msg.text)
  const ids=Array.from(msg.text.matchAll(/(?:需求|工单|工作项|#)\s*[#：:]?\s*(\d{5,16})(?!\d)/gu),m=>m[1])
  const explicit=items.filter(x=>ids.includes(x.id)||norm(x.title).length>=6&&body.includes(norm(x.title)))
  const unique=items.filter(x=>terms(x).some(t=>body.includes(t)&&items.filter(other=>norm(other.title).includes(t)).length===1))
  const byGroup=msg.kind==='dm'?[]:items.filter(x=>terms(x).includes(norm(msg.name)))
  const cycle=norm(sprint).length>=5&&body.includes(norm(sprint))
  if(ids.some(id=>!items.some(x=>x.id===id)))return {why:'编号不在当前迭代范围内'}
  if(new Set([...explicit,...unique]).size>1)return {why:'涉及多项需求，需选择'}
  if(explicit.length===1)return {item:explicit[0],why:ids.length?'需求编号一致':'完整标题一致'}
  if(unique.length===1){
    const x=unique[0]
    const anchors=terms(x).filter(t=>body.includes(t))
    const specific=anchors.some(t=>/[\u3400-\u9fff]/.test(t))
    if(specific||anchors.length>1||cycle)return {item:x,why:'原文与本迭代唯一需求匹配'}
    return {candidate:x,why:'仅命中项目简称'}
  }
  if(byGroup.length){
    // A specific title fragment in the message corroborates the group, even for long project names.
    if(body.length>=4){
      const cues=Array.from(body.matchAll(/(?=([\u3400-\u9fff]{4}))/gu),m=>m[1])
        .filter(t=>!/需求|上线|配置|发布|进度|联调|计划|完成|优化|开发|测试|功能|问题|确认|当前|时间|什么时候/.test(t))
      const matches=byGroup.filter(i=>cues.some(t=>norm(i.title).includes(t)&&items.filter(j=>norm(j.title).includes(t)).length===1))
      if(matches.length===1)return {item:matches[0],why:'群名和原文中的唯一标题片段一致'}
      if(matches.length>1)return {why:'原文同时提到多项需求',options:matches}
    }
    const mine=byGroup.filter(x=>x.mine&&x.todo)
    const candidate=byGroup.length===1?byGroup[0]:mine.length===1?mine[0]:null
    return {candidate,options:byGroup,why:byGroup.length===1?'仅群名匹配，待确认':byGroup.length+' 项同组需求'+(candidate?'，其中 1 项有我的待办':'，需选择')}
  }
  return {why:cycle?'匹配迭代，需求待确认':'还没有明确的需求线索',cycle}
}

export function snapshotWarning(data){
  if(data?.syncFailed)return 'Meegle 同步失败，当前进度待核实。'
  if(data?.updated===undefined)return ''
  const at=Date.parse(data.updated)
  return !Number.isFinite(at)||Date.now()-at>=30*60*1000?'Meegle 快照已过期，当前进度待核实。':''
}

export function suggestionFor(msg,item,data){
  if(msg.blocked)return ''
  const text=msg.text
  if(/测试消息|测试一下|收到没|能收到/.test(text))return '收到了，谢谢！'
  const config=/开关|配置|生效|数据源/.test(text)
  const rollout=/发布|上线|进度|进展|什么时候|时间|好了|回归|验收|部署|联调|提测|完成|怎么样|哪一步|排期|延期/.test(text)
  if(!item)return config||rollout?'你指的是哪一项需求？发我一下需求名或编号，我核实进度后回复你。':'收到，我先看一下。'
  const warning=snapshotWarning(data)
  if(warning)return warning
  if(!rollout&&!config)return /[?？]|麻烦|帮忙/.test(text)?'我先核对一下「'+item.title+'」的具体情况，再回复你。':'收到，谢谢同步。'
  const now=new Date()
  const today=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-')
  const plan=item.plan?'计划上线日期是 '+item.plan+'。':'单据里还没有计划上线日期。'
  const conflict=item.actual&&!['已完成','已上线'].includes(item.status)
  const task=item.tasks.find(t=>t.owners.includes('我')&&!t.done)
  const step=item.stages.find(s=>s[1]==='doing')
  const verify=item.stages.find(s=>s[0]==='UAT')
  let result='Meegle 里的状态是「'+item.status+'」。'
  if(task)result+='我这边的「'+task.name+'」还没标完成。'
  else if(step)result+='当前节点是「'+step[0]+'」。'
  if(config)return result+'配置是否已经发布、在哪些范围生效，还需要核对配置记录。'
  if(verify&&verify[1]==='not_started')result+='UAT 还没开始。'
  if(conflict)return result+'单据里填了实际上线日期 '+item.actual+'，和流程状态不一致，我先核对发布记录。'
  if(item.actual)return result+'单据记录的实际上线日期是 '+item.actual+'，实际放量范围还需要核实。'
  if(item.plan&&item.plan<today)return result+'原计划 '+item.plan+' 上线，日期已过，我需要核对发布记录。'
  if(item.plan&&/上线|发布|排期|时间|什么时候|哪天|延期|能上/.test(text)){
    return plan+result+'能否按时上线，我再确认一下。'
  }
  return result+plan+'实际发布情况还需要核实。'
}
