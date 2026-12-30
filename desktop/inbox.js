let letters=[],activeLetter=null,manual=false,connected=false,lastDelivery=0,failed=false
const drafts=new Map(),choices=new Map(),dismissed=new Set()
function resetInbox(){
  invalidateContext()
  letters=[];activeLetter=null;manual=false;connected=false;drafts.clear();choices.clear();dismissed.clear()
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
function mailList(){
  return card(inboxHeader()+(letters.length?'<div class="letters">'+letters.map((m,i)=>
    button('letter:'+i,'<div class="grow">'+split('<strong>'+mailTitle(m)+'</strong>','<small>'+esc(m.sample?'历史回看':m.replay?'初始未读':m.kind==='priority'?'优先 @我':m.origin)+'</small>')+'<span>'+esc(m.text||'需要核对原会话')+'</span></div>',m.id===activeLetter?'letter picked':'letter')).join('')+'</div>':'<p class="muted">暂时没有待答消息。可以先手动拟稿。</p>')+button('manual','手动拟稿','link'),'mailList')
}
function answerCard(){
  const m=currentLetter()
  if(!m||manual||page==='现在'&&m.sample)return reply()
  const match=binding(m),x=match.item
  const result=x?resultFor(m):null
  const text=drafts.get(m.id)??result?.text??suggestionFor(m,x)
  const relation=x?button('letterSource',icon('需求')+esc(x.title)+' · '+esc(data.sprint),'ref'):
    match.candidate?button('confirmCandidate',icon('需求')+'关联「'+esc(match.candidate.title)+'」？','ref')+
    '<small>候选 · '+esc(data.sprint)+' · '+esc(match.candidate.status)+'</small>':
    '<span class="muted">'+esc(match.cycle?data.sprint+' · ':'')+esc(match.why)+'</span>'
  return card(split(heading(page==='现在'?'回答':'建议回复',page==='现在'?'回答':'edit'),page==='现在'?next('nav:回答','来信 '+letters.length):button('dismiss','移除','link'))+
    '<div class="quote"><small>'+mailTitle(m)+'　·　'+esc(m.sample?'历史回看':m.replay?'初始未读':m.origin)+'</small><p>'+esc(m.text||'内容受限或已变更，请回飞书核对。')+'</p></div>'+
    (m.blocked?'':split('<div class="grow">'+relation+'</div>',button('linkLetter',x?'更换':'选择需求','link'))+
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
 case 'dismiss':if(!m)return true;dismissed.add(m.id);drafts.delete(m.id);choices.delete(m.id);letters=letters.filter(x=>x!==m);activeLetter=letters[0]?.id;break
 case 'evidence':if(m)showEvidence(m);return true
 case 'copyContext':if(m)copyContext(m);return true
 case 'openEvidence':if(m)openDocument(researchTarget(m)?.docs?.[id]);return true
 case 'compareMail':
   if(m)modal('最新建议','<p>'+esc(resultFor(m).text)+'</p>'+button('useNew','替换手改稿','primary')+button('close','保留原稿','plain'))
   return true
 case 'useNew':if(m)drafts.delete(m.id);dialog.close();break
 case 'copyMail':copy('mailDraft');return true
 case 'letterSource':if(m)modal('回复依据',details(binding(m).item));return true
 case 'linkLetter':
   if(!m)return true
   const preferred=binding(m).options||[]
   const ordered=[...preferred,...items.filter(x=>!preferred.includes(x))]
   modal('选择这条来信的需求','<div class="stack"><small>只影响这条回复，不切换当前工作。</small>'+ordered.map(x=>button('bind:'+x.id,esc(x.title),'row')).join('')+'</div>');return true
 case 'confirmCandidate':case 'bind':
   if(!m)return true
   choices.set(m.id,op==='bind'?id:binding(m).candidate.id)
   dialog.close()
   if(drafts.has(m.id))toast('已保留手写回复')
   break
 default:return false
 }
 researchInbox();render();return true
}
window.incoming=(rows,live)=>{
 if(!data)return
 const prior=currentLetter()
 const priorBinding=prior&&binding(prior).item?.id
 const before=JSON.stringify([connected,letters])
 lastDelivery=Date.now();failed=false;connected=live
 if(!live)resetInbox()
 letters=live?rows.filter(m=>!dismissed.has(m.id)).sort((a,b)=>Number(a.sample)-Number(b.sample)):[]
 for(const id of dismissed)if(!rows.some(m=>m.id===id))dismissed.delete(id)
 if(before===JSON.stringify([connected,letters]))return
 const disappeared=prior&&(!currentLetter()||priorBinding!==binding(currentLetter()).item?.id)
 if((disappeared||currentLetter()?.blocked||dialog.querySelector('.proofs'))&&dialog.open)dialog.close()
 if(prior&&(prior.sample||page==='现在')&&letters.some(x=>!x.sample)&&!drafts.has(activeLetter)&&!['draft','question','mailDraft'].includes(document.activeElement.id)&&!dialog.open)activeLetter=letters.find(x=>!x.sample).id
 if(!currentLetter()&&!manual&&!['draft','question'].includes(document.activeElement.id))activeLetter=letters[0]?.id
 for(const key of drafts.keys())if(!letters.some(x=>x.id===key&&!x.blocked))drafts.delete(key)
 for(const key of choices.keys())if(!letters.some(x=>x.id===key&&!x.blocked))choices.delete(key)
 if(live&&currentLetter())researchInbox()
 navigation()
 if(!['现在','回答'].includes(page))return
 if(disappeared||currentLetter()?.blocked||!['draft','mailDraft','question'].includes(document.activeElement.id)){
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
