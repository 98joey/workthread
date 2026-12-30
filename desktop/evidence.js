// Requests live only as long as their snapshot and the relevant message.
const packets=new Map(),matches=new Map(),pendingContext=new Map(),componentIds=new Map()
let contextSequence=0
function invalidateContext(){
  packets.clear();matches.clear();componentIds.clear()
  for(const entry of pendingContext.values())clearTimeout(entry.timer)
  pendingContext.clear()
}
function contextRequest(op,args,receive){
  if(!native)return
  const request=String(++contextSequence)
  const timer=setTimeout(()=>window.contextResult(request,null),65000)
  pendingContext.set(request,{receive,timer})
  native.postMessage({op,account:data.account,request,...args})
}
window.contextResult=(key,value)=>{
  const entry=pendingContext.get(key)
  if(!entry)return
  pendingContext.delete(key);clearTimeout(entry.timer)
  entry.receive(value)
}
function manualMessage(){
  return {id:'manual-'+selected.id,manual:true,text:record.question.trim()||'当前进度怎么样？',origin:'手动拟稿'}
}
function visibleMessage(){return currentLetter()||(page==='回答'?manualMessage():null)}
function manualSuggestion(){
  return page==='回答'?resultFor(manualMessage()).text:promptText()
}
function contextBinding(m){
  if(m.manual)return {item:selected,why:'手动选择的当前工作'}
  const base=resolveThread(m,threadRows(),items,data.sprint,choices,packets)
  const link=choices.has(m.id)?base:artifactLink(m,base,items,packets)
  const semantic=matches.get(m.id)?.candidate
  if(!link.item&&!link.candidate&&semantic)return {...link,candidate:semantic,why:'语义相近，需核对'}
  return link
}
// Preload a single personally assigned group candidate. Keep it out of the draft and agent input.
function researchTarget(m){
  const link=contextBinding(m)
  if(link.item)return link.item
  if(link.options&&link.candidate?.mine&&link.candidate.todo&&m.kind!=='dm'&&currentLetter()?.id===m.id)return link.candidate
}
function rankingQuery(m,link){
  const previous=link.turns?.at(-1)?.text
  return previous?previous+' '+m.text:m.text
}
function resultFor(m){
  const link=contextBinding(m),key=link.item?.id
  const pack=packets.get(key)?.pack
  const route=matches.get(m.id)
  const ranked=pack&&route?.packet===pack&&route.query===rankingQuery(m,link)?route:null
  return answerFor(m,link,data,pack,ranked?.scores,ranked?.advice)
}
function evidenceSummary(m,result){
  if(!result)return researchTarget(m)?button('evidence',icon('time')+'查看候选依据'+icon('next'),'ref proof'):''
  const label=!result.ready?native&&packets.has(binding(m).item?.id)?'正在查证…':'查看本地依据':result.conflict?'上线记录待核对':
    result.deliveryLabel||result.count+' 类依据'+(result.intent.includes('config')?' · 生效待核实':result.missing.includes('release')?' · 暂无发布回执':'')
  return button('evidence',icon('time')+esc(label)+icon('next'),'ref proof')+
    (!m.manual&&drafts.has(m.id)?button('compareMail','对照新建议','link'):'')
}
function showEvidence(m){
  const x=researchTarget(m)
  if(!x)return
  const verified=!!binding(m).item
  const result=verified?resultFor(m):answerFor(m,{item:x},data,packets.get(x.id)?.pack)
  const grouped=result.evidence.map(e=>'<section class="evidence">'+split(heading(e.name),'<small>'+esc(e.status)+'</small>')+
    e.lines.map(l=>'<p><small>'+esc(l.ref)+'</small>'+esc(l.text)+'</p>').join('')+
    (e.key==='docs'?['PRD','BRD'].filter(k=>x.docs?.[k]).map(k=>button('openEvidence:'+k,k+' ↗','link')).join(''):'')+'</section>').join('')
  const label=verified?'回复依据':'候选需求 · 尚未关联'
  const control=verified?button('copyContext','复制给 Agent','plain'):button('confirmCandidate','确认关联','primary')
  modal(label,'<div class="proofs"><strong>'+esc(x.title)+'</strong>'+deliveryGlance(x)+grouped+'</div>'+split('<small>文档描述预期，提交不代表部署。</small>',control))
}
// Project typed facts only. UI lines can contain names, paths and arbitrary delimiters.
function agentEvidence(item,result){
  const pack=packets.get(item.id)?.pack||{}
  if(!componentIds.has(item.id))componentIds.set(item.id,new Map())
  const ids=componentIds.get(item.id)
  function component(name){
    if(!name)return
    if(!ids.has(name))ids.set(name,'component-'+(ids.size+1))
    return ids.get(name)
  }
  function time(at){
    if(typeof at==='string'&&Number.isFinite(Date.parse(at)))return new Date(at).toISOString()
  }
  const allowed=(value,values)=>values.includes(value)?value:'unknown'
  const environment=env=>allowed(env,['test','staging','production'])
  const git=[],release=[]
  for(const f of pack.git?.facts||[]){
    const id=component(f.repo||(f.ref?.includes(' · ')?f.ref.split(' · ')[0]:undefined))
    git.push({component:id,at:time(f.at),text:'关联提交'})
    if(f.mr)git.push({component:id,at:time(f.mr.at),state:allowed(f.mr.state,Object.keys(mrStates)),text:'MR'})
  }
  for(const f of pack.release?.facts||[]){
    const state=allowed(f.state,Object.keys(receiptStates))
    release.push({component:component(f.component),at:time(f.at),environment:environment(f.environment),state,text:receiptStates[state]})
  }
  function addCheck(name,c,text){
    release.push({component:component(name),at:time(c.checked),environment:environment(c.environment),
      state:allowed(c.state,['version','confirmation','pipeline']),result:allowed(c.result,['success','failed']),text})
  }
  const checks=pack.release?.checks||[]
  for(const c of checks)addCheck(c.repo,c,'版本核对，非部署回执')
  for(const s of pack.inventory?.services||[])
    if(s.check&&!checks.some(c=>c.repo===s.name))addCheck(s.name,s.check,'交付清单中的服务，关联及部署待核实')
  const status=allowed(item.status,['待评审','待开发','开发中','研发中','测试中','已完成','已上线','已取消'])
  const lines={git,release,meegle:[{at:time(data.updated),state:snapshotWarning(data)?'unknown':status,text:'流程快照'}],
    docs:result.evidence.find(e=>e.key==='docs').lines.map(l=>({used:l.used,text:'文档条款，原文已省略'}))}
  return result.evidence.filter(e=>Object.hasOwn(lines,e.key)).map(e=>({
    source:e.key,coverage:e.status,lines:lines[e.key].map((l,i)=>({id:e.key+'-'+i,...l}))
  }))
}
function copyContext(m){
  const x=binding(m).item
  if(!x)return
  const r=resultFor(m)
  const packet={version:'workthread.answer.v1',intent:r.intent,
    constraints:['只核查，不发送或执行','只能引用以下事实，不推断生产生效'],
    evidence:agentEvidence(x,r)}
  const text=JSON.stringify(packet,null,2)
  if(native)native.postMessage({op:'copy',text})
  else navigator.clipboard.writeText(text).then(()=>toast('已复制核查摘要'),()=>toast('剪贴板不可用'))
}
function updateAnswer(){
  const m=visibleMessage()
  if(!m)return
  const area=$(m.manual?'draft':'mailDraft')
  if(!area)return
  const link=binding(m),result=link.item?resultFor(m):null
  const modified=m.manual?record.draft:drafts.has(m.id)
  if(!modified&&document.activeElement!==area)area.value=result?.text??suggestionFor(m)
  if($('mailProof'))$('mailProof').innerHTML=evidenceSummary(m,result)
  if(dialog.open&&dialog.querySelector('.proofs')){
    const y=dialog.scrollTop
    showEvidence(m);dialog.scrollTop=y
  }
}
function rankEvidence(m,record){
  const packet=record?.pack
  if(!packet)return
  const query=rankingQuery(m,contextBinding(m))
  if(matches.get(m.id)?.packet===packet&&matches.get(m.id).query===query)return
  const route={packet,scores:[],query}
  matches.set(m.id,route)
  const texts=packet.docs.facts.map(f=>f.text)
  const topics=['开关是否已经启用','应该联系哪一位处理','线上可以使用了吗','改动合入主干了吗','具体有哪些业务要求','工作进行到什么阶段了']
  contextRequest('rank',{query,texts:[...texts,...topics]},scores=>{
    if(matches.get(m.id)!==route||!Array.isArray(scores))return
    route.scores=scores.slice(0,texts.length)
    const intents=scores.slice(texts.length).map((score,i)=>({score,key:Object.keys(questions)[i]})).sort((a,b)=>b.score-a.score)
    if(!route.advice&&intents[0]?.score>.8&&intents[0].score-intents[1]?.score>.05)route.advice={intent:intents[0].key}
    if(visibleMessage()?.id===m.id)updateAnswer()
  })
  if(m.manual||m.sample||m.replay||m.origin==='通知')return
  contextRequest('advise',{query,texts},plan=>{
    if(matches.get(m.id)!==route||!plan?.intent)return
    route.advice=plan
    if(visibleMessage()?.id===m.id)updateAnswer()
  })
}
function requestEvidence(m){
  if(!native||m.blocked||m.boundary)return
  const link=contextBinding(m),item=researchTarget(m)
  if(!link.item&&!m.sample&&!m.replay&&m.origin!=='通知'&&artifactCue.test(m.text)&&!/编号|多项/.test(link.why)){
    for(const x of items.filter(i=>i.mine&&i.todo).slice(0,2))requestItem(x)
    return
  }
  if(!item){
    if(matches.has(m.id)||link.candidate||link.options||/编号|多项/.test(link.why)||m.text.length<6)return
    const route={}
    matches.set(m.id,route)
    contextRequest('rank',{query:m.text,texts:items.map(x=>x.title)},scores=>{
      if(!Array.isArray(scores)||matches.get(m.id)!==route)return
      const sorted=scores.map((val,i)=>({val,item:items[i]})).sort((a,b)=>b.val-a.val)
      const first=sorted[0]
      if(!first||first.val<.79||first.val-(sorted[1]?.val||0)<.05)return
      route.candidate=first.item
      if(currentLetter()?.id===m.id&&!binding(m).item&&$('mailDraft')&&document.activeElement!==$('mailDraft')&&!dialog.open)render()
    })
    return
  }
  requestItem(item,link.item?m:null)
}
function requestItem(item,m){
  let record=packets.get(item.id)
  if(record&&Date.now()-record.at<300000){if(m)rankEvidence(m,record);return}
  record={at:Date.now()}
  packets.set(item.id,record)
  contextRequest('research',{item:item.id,updated:data.updated,sprint:data.sprint},value=>{
    if(packets.get(item.id)!==record)return
    const active=currentLetter(),before=active&&binding(active)
    record.pack={}
    for(const k of sources)record.pack[k]=Array.isArray(value?.[k]?.facts)?value[k]:{status:'unavailable',facts:[]}
    record.pack.inventory=value?.inventory
    updateDelivery(item)
    const related=threadRows().filter(x=>!x.boundary&&!x.blocked&&researchTarget(x)?.id===item.id)
    if(page==='回答'&&!currentLetter()&&selected.id===item.id)related.push(manualMessage())
    const after=active&&binding(active)
    // The last reply can disambiguate a different packet which arrived first.
    if(after?.item&&before.item!==after.item&&after.item!==item)related.push(active)
    if(active&&(before.item!==after.item||before.candidate!==after.candidate||before.why!==after.why)&&['现在','回答'].includes(page)&&
        !dialog.open&&document.activeElement!==$('mailDraft'))render()
    for(const x of related){
      const linked=contextBinding(x).item
      if(linked)rankEvidence(x,packets.get(linked.id))
    }
    if(related.some(x=>visibleMessage()?.id===x.id))updateAnswer()
  })
}
function researchInbox(){
  if(!native||!data)return
  const live=threadRows().filter(x=>!x.boundary&&!x.blocked)
  const active=new Set(live.map(x=>x.id))
  if(visibleMessage()?.manual)active.add(visibleMessage().id)
  for(const id of matches.keys())if(!active.has(id))matches.delete(id)
  const batch=[visibleMessage(),...live.filter(x=>!x.replay&&!x.sample)].filter(Boolean)
  const seen=new Set()
  for(const m of batch){
    if(!seen.has(m.id))requestEvidence(m)
    seen.add(m.id)
    if(seen.size>=6)break
  }
}
