// A date can conflict before a platform check. Hard failures come from inspected records.
function issueReason(x){
  const hard=packets.get(x.id)?.pack&&deliveryFor(x).gates.find(g=>g.hard)
  return hard?.label||(x.actual&&!['已完成','已上线'].includes(x.status)?'实际上线 '+x.actual+'，流程未完成':'')
}
function issueSummary(){
  return issues.length?'有 '+issues.length+' 项需求需要核对交付':'已查记录中暂无交付冲突'
}
function issueHint(){
  return issues.length?issueReason(issues[0]):'仅覆盖当前迭代的单据与已查到的发布记录。'
}
function issueList(){
  return items.filter(issueReason).sort((a,b)=>Number(hasBlocker(b))-Number(hasBlocker(a)))
}
function hasBlocker(x){
  return Boolean(packets.get(x.id)?.pack&&deliveryFor(x).gates.some(g=>g.hard))
}
function briefNotice(){
  const hard=deliveryFor(selected).gates.filter(g=>g.hard).map(g=>g.label)
  return [hard.join('，'),record.brief!=null?'保留了手改简报，可按最新进度重建。':'简报随查证结果更新，可直接编辑。'].filter(Boolean).join(' · ')
}
function refreshIssues(){
  issues=issueList()
  navigation()
  if($('issueSummary'))$('issueSummary').textContent=issueSummary()
  if($('issueHint'))$('issueHint').textContent=issueHint()
  if(page==='交接'&&$('brief')){
    if(record.brief==null&&$('brief').value!==brief())$('brief').value=brief()
    $('briefNotice').textContent=briefNotice()
  }
  if(['确认','迭代','需求'].includes(page)){
    const focus=document.activeElement?.dataset?.do
    $('view').innerHTML=content()
    if(focus)Array.from($('view').querySelectorAll('[data-do]')).find(b=>b.dataset.do===focus)?.focus({preventScroll:true})
  }
}
function cycleOptions(){
  const rows=data.cycles||[]
  const missing=data.unavailableCount||0
  const note=missing?'<p class="muted">'+esc(missing)+' 项未能同步，将在下次同步时重试。</p>':''
  if(rows.length<2||!native)return note
  const spaces=Array.from(new Set(rows.map(c=>c.account)))
  return '<div class="actions">'+rows.map((c,i)=>{
    const label=[spaces.length>1?'空间 '+(spaces.indexOf(c.account)+1):'',c.sprint,c.period?.join(' — ')].filter(Boolean).join(' · ')
    const active=c.account===data.account&&c.cycleId===data.cycleId
    return active?'<strong>'+esc(label)+'</strong>':button('cycle:'+i,esc(label),'plain')
  }).join('')+'</div>'+note
}
function switchCycle(id){
  const row=data.cycles?.[Number(id)]
  if(!native||!row||busy)return
  native.postMessage({op:'scope',account:row.account,cycleId:row.cycleId})
}
