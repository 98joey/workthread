let letters=[],activeLetter=null,manual=false,connected=false,lastDelivery=0,failed=false
const drafts=new Map(),choices=new Map(),dismissed=new Set()
const boundaries=new Map()
function rememberBoundary({id,thread,stamp}){
  if(thread&&stamp)boundaries.set(id,{id,thread,stamp,boundary:true})
}
// On equal timestamps, a gap must win over a possible anchor.
function threadRows(){return [...boundaries.values(),...letters]}
function resetInbox(){
  invalidateContext()
  letters=[];activeLetter=null;manual=false;connected=false;drafts.clear();choices.clear();dismissed.clear();boundaries.clear()
}
function attentionCount(){return letters.filter(x=>!x.sample).length}
function currentLetter(){return letters.find(m=>m.id===activeLetter)}
function binding(m){return contextBinding(m)}
function mailTitle(m){
  return esc(m.name)+(m.sender&&m.name!==m.sender?' · '+esc(m.sender):'')
}
function statusLabel(){
  return failed?'本机连接不可用':connected?'飞书已连接':'等待飞书扩展'
}
function inboxHeader(){
  return split(heading('飞书来信','回答'),'<small class="live">'+esc(statusLabel())+' · '+letters.length+' 条</small>')
}
// Detached drafts contain only the user's edit. They never enter the thread or saved records.
function retainedDrafts(){
  const visible=new Set(letters.map(m=>m.id))
  return [...drafts.keys()].filter(id=>!visible.has(id))
}
function recoveryLink(){
  const count=retainedDrafts().length
  return count?button('recoverMail',icon('edit')+'找回手改稿 · '+count,'link'):''
}
function showRetained(){
  const rows=retainedDrafts().map(id=>'<div><textarea readonly aria-label="手改稿" id="retained-'+esc(id)+'">'+esc(drafts.get(id))+'</textarea>'+
    split(button('forgetMail:'+id,'清除此稿','link'),button('copyRetained:'+id,'复制','plain'))+'</div>')
  if(rows.length)modal('找回手改稿','<div class="stack retained"><small>原消息已移出队列。手改稿仅在本窗口保留，复制前请回飞书核对。</small>'+rows.join('')+'</div>')
}
function mailList(){
  return card(inboxHeader()+recoveryLink()+(letters.length?'<div class="letters">'+letters.map((m,i)=>
    button('letter:'+i,'<div class="grow">'+split('<strong>'+mailTitle(m)+'</strong>','<small>'+esc(m.sample?'历史回看':m.replay?'初始未读':m.kind==='priority'?'优先 @我':m.origin)+'</small>')+'<span>'+esc(m.text||'需要核对原会话')+'</span></div>',m.id===activeLetter?'letter picked':'letter')).join('')+'</div>':'<p class="muted">暂时没有待答消息。可以先手动拟稿。</p>')+button('manual','手动拟稿','link'),'mailList')
}
function answerCard(){
  const m=currentLetter()
  if(!m||manual||page==='现在'&&m.sample)return reply()
  const match=binding(m),x=match.item
  const result=x?resultFor(m):null
  const text=drafts.get(m.id)??result?.text??suggestionFor(m,x)
  const mismatch=page==='现在'&&x&&x.id!==selected.id
    ?'<p class="mailMismatch">'+icon('warn')+'<span>回复与当前工作是不同需求。交付进度来自「'+esc(selected.title)+'」，本条回复依据「'+esc(x.title)+'」。</span></p>':''
  const relation=x?button('letterSource',icon('需求')+esc(x.title)+' · '+esc(data.sprint),'ref'):
    match.candidate?button('confirmCandidate',icon('需求')+'关联「'+esc(match.candidate.title)+'」？','ref')+
    '<small>候选 · '+esc(data.sprint)+' · '+esc(match.candidate.status)+'</small>':
    '<span class="muted">'+esc(match.cycle?data.sprint+' · ':'')+esc(match.why)+'</span>'
  return card(split(heading(page==='现在'?'回答':'建议回复',page==='现在'?'回答':'edit'),page==='现在'?next('nav:回答','来信 '+letters.length):button('dismiss','移除','link'))+
    '<div class="quote"><small>'+mailTitle(m)+'　·　'+esc(m.sample?'历史回看':m.replay?'初始未读':m.origin)+'</small><p>'+esc(m.text||'内容受限或已变更，请回飞书核对。')+'</p></div>'+
    (page==='现在'?recoveryLink():'')+
    (m.blocked?'':mismatch+split('<div class="grow">'+relation+'</div>',button('linkLetter',x?'更换':'选择需求','link'))+
    (page==='回答'?'<small>'+esc(match.why)+(x?' · '+esc(x.status)+' · 快照 '+esc(data.updated.slice(0,16).replace('T',' ')):'')+'</small>':'')+
    '<textarea id="mailDraft" aria-label="来信建议回复" maxlength="4000">'+esc(text)+'</textarea>'+
    '<div class="spread" id="mailProof">'+evidenceSummary(m,result)+'</div>'+
    split('<small>仅拟稿，不自动发送</small>',button('copyMail',icon('clip')+'复制','plain'))),'reply mail')
}
function answerPage(){return '<div class="inbox">'+mailList()+'<div class="stack">'+answerCard()+(manual||!currentLetter()?card(split(heading('手动拟稿依据'),next('nav:需求','切换需求'))+'<p>'+esc(selected.title)+'</p>'):'')+'</div></div>'}
function letterAction(op,id){
 const m=visibleMessage()
 switch(op){
 case 'letter':activeLetter=letters[Number(id)]?.id;manual=false;break
 case 'manual':manual=true;activeLetter=null;break
 case 'dismiss':
   if(!m||m.manual)return true
   rememberBoundary(m);dismissed.add(m.id);window.workthreadWeb?.change(m.id,'mail',undefined);drafts.delete(m.id);choices.delete(m.id)
   letters=letters.filter(x=>x!==m);activeLetter=letters[0]?.id;break
 case 'recoverMail':showRetained();return true
 case 'copyRetained':if(retainedDrafts().includes(id))copy('retained-'+id);return true
 case 'forgetMail':
   if(!retainedDrafts().includes(id))return true
   window.workthreadWeb?.change(id,'mail',undefined);drafts.delete(id);closeDialog();break
 case 'evidence':if(m)showEvidence(m);return true
 case 'copyContext':if(m)copyContext(m);return true
 case 'openEvidence':if(m)openDocument(researchTarget(m)?.docs?.[id]);return true
 case 'compareMail':
   if(m)modal('最新建议','<p>'+esc(resultFor(m).text)+'</p>'+button('useNew','替换手改稿','primary')+button('close','保留原稿','plain'))
   return true
 case 'useNew':if(m){window.workthreadWeb?.change(m.id,'mail',undefined);drafts.delete(m.id)}closeDialog();break
 case 'copyMail':
   if(m&&!drafts.has(m.id)&&snapshotWarning(data))$('mailDraft').value=resultFor(m).text
   copy('mailDraft');return true
 case 'letterSource':if(m)modal('回复依据',details(binding(m).item));return true
 case 'linkLetter':
   if(!m)return true
   const preferred=binding(m).options||[]
   const ordered=[...preferred,...items.filter(x=>!preferred.includes(x))]
   modal('选择这条来信的需求','<div class="stack"><small>只影响这条回复，不切换当前工作。</small>'+ordered.map(x=>button('bind:'+x.id,esc(x.title),'row')).join('')+'</div>');return true
 case 'confirmCandidate':case 'bind':
   if(!m)return true
   choices.set(m.id,op==='bind'?id:binding(m).candidate.id)
   closeDialog()
   if(drafts.has(m.id))toast('已保留手写回复')
   break
 default:return false
 }
 researchInbox();render();return true
}
function reconcileLetters(rows,evicted){
 const next=new Map(rows.map(m=>[m.id,m]))
 const previous=new Set(letters.map(m=>m.id))
 // Only legacy senders lack explicit displacement IDs.
 const overflow=!Array.isArray(evicted)&&rows.length===100&&rows.some(m=>!previous.has(m.id)&&!dismissed.has(m.id))
 const session=id=>id.slice(0,id.indexOf('/')+1)
 for(const id of drafts.keys()){
   const row=next.get(id)
   if(row&&!row.blocked)continue
   const sameSession=rows.length&&session(id)===session(rows[0].id)
   if(!row&&sameSession&&(overflow||evicted?.includes(id)||!previous.has(id)))continue
   drafts.delete(id)
 }
 for(const id of choices.keys())if(!next.has(id)||next.get(id).blocked)choices.delete(id)
 for(const m of letters)if(!next.has(m.id))rememberBoundary(m)
 for(const id of dismissed)if(!next.has(id))dismissed.delete(id)
 letters=rows.filter(m=>!dismissed.has(m.id)).sort((a,b)=>Number(a.sample)-Number(b.sample))
 // Once no earlier anchor survives, this gap cannot affect a follow-up.
 for(const [id,gap] of boundaries){
   if(dismissed.has(id))continue
   const earlier=letters.some(m=>m.thread===gap.thread&&m.stamp<=gap.stamp&&gap.stamp-m.stamp<=300000)
   if(next.has(id)||!earlier)boundaries.delete(id)
 }
}
function mailContext(m){
 if(!m)return
 const link=binding(m)
 return JSON.stringify([m.id,m.text,m.blocked,link.item?.id,link.candidate?.id,link.turns?.map(t=>[t.id,t.text])])
}
window.incoming=(rows,live,evicted)=>{
 if(!data)return
 const prior=currentLetter(),inspecting=dialog.open
 const priorContext=mailContext(prior)
 const retained=retainedDrafts()
 const before=JSON.stringify([connected,letters,retained])
 lastDelivery=Date.now();failed=false;connected=live
 if(live)reconcileLetters(rows,evicted)
 else {resetInbox();refreshIssues()}
 const remaining=retainedDrafts()
 if(before===JSON.stringify([connected,letters,remaining]))return
 const changed=priorContext!==mailContext(currentLetter())
 const stale=dialog.querySelector('.retained')?retained.some(id=>!remaining.includes(id)):changed
 if(stale||!live)closeDialog()
 const editing=['draft','question','mailDraft'].includes(document.activeElement.id)
 if(prior&&(prior.sample||page==='现在')&&!drafts.has(activeLetter)&&!editing&&!inspecting){
   const newest=letters.find(x=>!x.sample)
   if(newest)activeLetter=newest.id
 }
 if(!currentLetter()&&!manual&&!dialog.open&&!['draft','question'].includes(document.activeElement.id))activeLetter=letters[0]?.id
 if(live)researchInbox()
 navigation()
 if(!['现在','回答'].includes(page))return
 if(changed||currentLetter()?.blocked||!editing){
   $('view').innerHTML=content()
 }else if(page==='回答'){
   const list=document.querySelector('.mailList')
   if(list)list.outerHTML=mailList()
 }
}
window.bridgeFailure=()=>{failed=true;connected=false;if(data){navigation();const list=document.querySelector('.mailList');if(list)list.outerHTML=mailList()}}
setInterval(()=>{
 if(connected&&Date.now()-lastDelivery>95000){
   connected=false;navigation()
   if(page==='回答'&&document.querySelector('.mailList'))document.querySelector('.mailList').outerHTML=mailList()
 }
},15000)
