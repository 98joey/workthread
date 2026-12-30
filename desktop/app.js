'use strict'
const $=id=>document.getElementById(id)
const paths={
  现在:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  继续:'M3 4v5h5M3 9a9 9 0 1 1 .5 7M12 7v5l3 2',
  回答:'M7 19l-4 2 1-5a9 8 0 1 1 3 3M8 10h8m-8 4h5',
  交接:'M3 7h17l-4-4M21 17H4l4 4',
  确认:'M20 11v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h8M8 11l4 4L22 4',
  需求:'M5 3h10l5 5v13H5zM14 3v6h6M9 13h7M9 17h5',
  迭代:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  search:'M17.5 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5.5 5.5',
  refresh:'M20 4v6h-6M4 20v-6h6M4 9a8.5 8.5 0 0 1 16 1M20 15a8.5 8.5 0 0 1-16-1',
  next:'m9 5 7 7-7 7',arrow:'M4 12h16m-6-6 6 6-6 6',ok:'m4 12 5 5L20 6',close:'m6 6 12 12M18 6 6 18',
  clip:'M9 9h12v12H9zM15 5V3H3v12h2',focus:'M9 3H4v5m11-5h5v5M4 16v5h5m11-5v5h-5M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',warn:'M12 8v5m0 3v.2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',edit:'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4'
}
const icon=k=>'<svg class="i" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>'
const esc=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
const button=(action,body,css='',label='')=>'<button type="button" class="'+css+'" data-do="'+esc(action)+'" '+(label?'aria-label="'+label+'" title="'+label+'"':'')+'>'+body+'</button>'
const native=window.workthreadWeb||window.webkit?.messageHandlers?.workthread
let data=JSON.parse($('initial').textContent),state={},page='现在',filter='全部',busy=false,toastTimer
let items,selected,issues,record,storageKey,questionDelay
const displayDate=s=>s?Number(s.slice(5,7))+' 月 '+Number(s.slice(8,10))+' 日':'待核实'
const today=()=>new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'long'}).format(new Date())
const names=l=>l.join('、')||'尚未分配'
const mine=x=>x.tasks.find(t=>!t.done&&t.owners.includes('我'))
const field=(k,v)=>'<div class="field"><span>'+esc(k)+'</span><div>'+esc(v)+'</div></div>'
const card=(body,cls='')=>'<section class="card '+cls+'">'+body+'</section>'
const split=(left,right)=>'<div class="spread">'+left+right+'</div>'
const heading=(text,i)=>'<h2>'+(i?icon(i):'')+esc(text)+'</h2>'
const next=(action,text)=>button(action,esc(text)+icon('next'),'link')
const source=()=>next('source','查看依据')
const dialog=$('modal')
let overwriteTarget
function closeDialog(){
  overwriteTarget=null
  dialog.close()
  dialog.innerHTML=''
}
function toast(text){$('toast').textContent=text;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').textContent='',2400)}
function persist(field,remove=false){
  state.selected=selected.id
  try{
    if(native)native.postMessage({op:'save',key:storageKey,state,field,remove,selected:!field})
    else localStorage.setItem(storageKey,JSON.stringify(state))
  }catch{toast('本地保存不可用，请复制草稿')}
}
function load(snapshot,saved){
  data=snapshot
  storageKey='workthread-'+data.account
  try{state=saved||JSON.parse(localStorage.getItem(storageKey)||'{}')}catch{state={}}
  state.records??={}
  items=data.items
  issues=issueList()
  pick(items.find(x=>x.id===state.selected)||items[0])
}
function pick(x){
  selected=x
  record=state.records[x.id]??={}
  record.note??=''
  record.question??=''
  record.draft??=''
}
function promptText(){
 const warning=snapshotWarning(data)
 if(warning)return warning
  const x=selected,q=record.question
  if(/配置|生效|开关/.test(q))return '这项需求在 Meegle 中显示为「'+x.status+'」。配置是否已经发布、实际生效范围还需要核实，我查完再同步。'
  if(q&&!/上线|发布|进度|什么时候|时间|做好|完成|排期|可以测|怎么样|哪一步/.test(q))return '你问的是「'+x.title+'」这项需求吗？我想先确认一下具体范围，再给你准确答复。'
  const step=mine(x)
  return '目前需求状态是「'+x.status+'」。'+(step?'我负责的「'+step.name+'」还在处理中。':'')+(x.actual?'单据记录的实际上线时间为 '+displayDate(x.actual)+'，我会再核对发布记录。':x.plan?'单据计划 '+displayDate(x.plan)+' 上线，实际发布时间还要再确认。':'目前还没有可确认的上线日期。')
}
/*INBOX*/
function navigation(){
 const nav=k=>button('nav:'+k,icon(k)+k+(k==='回答'&&attentionCount()?'<span class="count blues">'+attentionCount()+'</span>':k==='确认'&&issues.length?'<span class="count">'+issues.length+'</span>':''),k===page?'on':'')
 $('side').innerHTML='<div class="brand"><!--LOGO-->Workthread</div>'+['现在','继续','回答','交接','确认'].map(nav).join('')+'<label>工作范围</label>'+nav('需求')+nav('迭代')+'<div class="spacer"></div>'+button('syncInfo','<span class="dot"></span><span>Meegle<small>'+esc(busy?'同步中…':data.updated.slice(5,16).replace('T',' ')+' 快照')+'</small></span>'+icon('next'),'sync')
 $('head').innerHTML=split('<h1>'+page+'</h1>','<small>'+esc(page==='现在'?today():data.sprint)+'</small>').replace('spread','date')+'<div class="tools">'+button('search',icon('search')+'搜索<kbd>⌘ K</kbd>')+button(native?'sync':'syncInfo',icon('refresh'),'',native?'同步 Meegle':'数据来源')+'</div>'
}
function timeline(){
 const stages=selected.stages.filter(s=>!['需求创建','结束'].includes(s[0]))
 const order=['产品转化','需求开发','UAT','功能发布']
 stages.sort((a,b)=>order.indexOf(a[0])-order.indexOf(b[0]))
 const content=stages.map(([name,status,owners])=>{
   const cls=['finished','doing','not_started'].includes(status)?status:''
   return '<div class="step '+cls+'"><div class="mark">'+(cls==='finished'?icon('ok'):'')+'</div><div><strong>'+esc(name)+'</strong><small>'+esc(names(owners))+'</small></div><div class="state">'+({finished:'已完成',doing:'进行中',not_started:'未开始'}[cls]||'待核实')+'</div></div>'
 }).join('')
 return card(split(heading('交付进度'),next('detail','查看需求'))+'<div id="deliveryGlance">'+deliveryGlance(selected)+'</div><div class="timeline">'+(content||field('状态',selected.status)+selected.current.map(([n,o])=>field(n,names(o))).join('')+'<p class="muted">尚未取得完整节点。</p>')+'</div>')
}
function reply(){
 return card(split(heading('回答','回答'),source())+'<input id="question" aria-label="飞书原话" maxlength="900" placeholder="粘贴飞书原话，按当前需求拟稿" value="'+esc(record.question)+'">'+split('<span class="muted">建议回答</span>',button('generate','重新拟稿','link'))+'<textarea id="draft" maxlength="4000" aria-label="建议回答">'+esc(record.draft||manualSuggestion())+'</textarea>'+(page==='回答'?'<div class="spread" id="mailProof">'+evidenceSummary(manualMessage(),resultFor(manualMessage()))+'</div>':'')+split('<small>仅本地拟稿 · 不自动发送</small>',button('copyDraft',icon('clip')+'复制','plain')),'reply')
}
function focus(){
 const task=mine(selected)
 return '<section class="hero"><div class="art">'+$('art').innerHTML+'</div><div class="text"><div class="focus">'+icon('focus')+'当前重点<span>·　'+esc(selected.status)+'</span></div><h2>'+esc(task?.name||selected.title)+'</h2><p>'+esc(task?selected.title:data.sprint)+'</p><div class="actions">'+button('nav:继续','继续处理'+icon('arrow'),'primary')+button('source',icon('time')+(selected.plan?'计划 '+displayDate(selected.plan)+' 上线':'上线时间待核实'),'secondary')+'</div></div></section>'
}
function listRow(x){
 return button('item:'+x.id,'<div class="grow"><h3>'+esc(x.title)+'</h3><small>'+esc(x.current.map(c=>names(c[1])).join(' · ')||'无当前节点')+'　·　'+esc(issueReason(x)||'计划 '+(x.plan||'待核实'))+'</small></div><span class="state '+(issues.includes(x)?'amber':'')+'">'+esc(x.status)+'</span>'+icon('next'),'row')
}
function details(x){
 return '<div class="stack"><div class="large">'+esc(x.title)+'</div><div>'+field('需求 ID',x.id)+field('迭代',data.sprint)+field('当前状态',x.status)+field('计划上线',x.plan||'待核实')+field('实际上线字段',x.actual||'未取到')+field('发布应用',x.app?'有记录，需核对发布单':'未取到应用清单')+field('配置',x.config?'存在配置线索，需查证':'配置内容与生效情况待查证')+'</div>'+deliveryGlance(x)+heading('参与分工')+'<div>'+x.roles.map(([k,v])=>field(k,names(v))).join('')+'</div><small>Meegle · '+esc(data.updated.slice(0,16).replace('T',' '))+'　单据字段不代表生产生效。</small>'+button('select:'+x.id,x.id===selected.id?'继续处理':'设为当前工作','primary')+'</div>'
}
function docs(x){
 const links=Object.entries(x.docs||{}).filter(([name])=>['BRD','PRD'].includes(name))
 return links.length?'<div class="actions">'+links.map(([name])=>button('doc:'+name,icon('需求')+name+' ↗','plain')).join('')+'</div>':''
}
function follow(){
 const x=selected
 return '<div class="stack">'+card(split(heading('当前需求'),source())+'<div class="large">'+esc(x.title)+'</div><p>'+esc(x.status)+' · '+esc(x.plan?'计划 '+x.plan+' 上线':'计划待核实')+'</p>'+docs(x)+'<div>'+x.tasks.map(t=>field(names(t.owners),t.name+' · '+(t.done?'已完成':'未完成'))).join('')+'</div>')+
 card(split(heading('工作笔记','edit'),'<small>自动保存到本机</small>')+'<textarea id="note" maxlength="8000" aria-label="工作笔记" placeholder="记下中断的位置、验证结果或下一步…">'+esc(record.note)+'</textarea><div class="actions">'+button('nav:交接','生成交接简报','primary')+button('nav:回答','准备答复','plain')+'</div>')+timeline()+'</div>'
}
function brief(){
 const x=selected
 return ['【'+x.title+'】',data.sprint+' · '+x.status,'计划上线 '+(x.plan||'待核实'),'实际上线字段 '+(x.actual||'未取到'),...x.tasks.map(t=>names(t.owners)+' · '+t.name+' · '+(t.done?'完成':'未完成')),...handoffDelivery(x),record.note?'工作笔记\n'+record.note:'','来源 · Meegle '+data.updated.slice(0,16).replace('T',' ')].filter(Boolean).join('\n')
}
function content(){
 if(page==='现在')return focus()+'<div class="grid">'+timeline()+answerCard()+'</div>'+card(button('nav:确认','<span class="flag">'+icon('warn')+'</span><div class="grow"><h3 id="issueSummary">'+esc(issueSummary())+'</h3><small id="issueHint">'+esc(issueHint())+'</small></div>'+icon('next'),'row'),'fold')
 if(page==='继续')return follow()
 if(page==='回答')return answerPage()
 if(page==='交接')return card(split(heading('交接简报'),source())+'<p id="briefNotice" class="muted" aria-live="polite">'+esc(briefNotice())+'</p><br><textarea aria-label="交接简报" rows="12" id="brief">'+esc(record.brief??brief())+'</textarea><div class="actions">'+button('copyBrief',icon('clip')+'复制简报','primary')+button('rebrief','按最新进度重建','plain')+'</div>')
 if(page==='确认')return '<div class="stack">'+card(heading('交付待核对')+'<p>共 '+issues.length+' 项。仅含本次可见的日期冲突和已查到的发布阻塞。</p>')+(issues.length?card(issues.map(listRow).join('')):'')+'</div>'
 const range=filter==='我参与的'?items.filter(x=>x.mine):filter==='待核对'?issues:items
 const info=page==='迭代'?card(split(heading(data.sprint,'迭代'),'<span class="muted">'+esc(data.period.join(' — '))+'</span>')+cycleOptions()+'<div class="meta">'+[...new Set(items.map(x=>x.status))].map(k=>'<span>'+esc(k)+'　<b>'+items.filter(x=>x.status===k).length+'</b></span>').join('')+'</div>'):''
 return '<div class="stack">'+info+card(split('<div class="pill">'+['全部','我参与的','待核对'].map(k=>button('filter:'+k,k,k===filter?'on':'')).join('')+'</div>','<small>'+range.length+' 项需求</small>')+(range.map(listRow).join('')||'<p>此范围内没有需求。</p>'))+'</div>'
}
function render(){
 navigation()
 $('view').innerHTML=content()
 if(!matchMedia('(prefers-reduced-motion: reduce)').matches)$('view').animate([{opacity:.62,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],{duration:180,easing:'ease-out'})
}
function modal(title,html){
 dialog.innerHTML=split(heading(title),button('close',icon('close'),'','关闭'))+html
 if(!dialog.open)dialog.showModal()
 dialog.scrollTop=0
}
function search(){
 modal('搜索需求','<input type="search" id="query" placeholder="需求名称、编号或协作人" aria-label="搜索需求"><div id="results"></div>')
 const update=()=>{
  const q=$('query').value.trim().toLowerCase()
  $('results').innerHTML=items.filter(x=>[x.title,x.id,...x.roles.flat(2),...x.current.flat(2)].join(' ').toLowerCase().includes(q)).map(listRow).join('')||'<p>没有匹配的需求。</p>'
 }
 $('query').oninput=update
 $('query').focus()
 update()
}
function copy(id){
 const field=$(id)
 if(native){native.postMessage({op:'copy',text:field.value});return}
 field.select()
 if(!document.execCommand('copy'))return toast('已选中，请手动复制')
 toast('已复制')
}
function openDocument(url){
  if(!/^https:\/\/[A-Za-z0-9-]+\.feishu\.cn\/(docx|wiki)\/[A-Za-z0-9]+$/.test(url))return
  if(native)native.postMessage({op:'open',url})
  else window.open(url,'_blank','noopener,noreferrer')
  return
 }
function run(action){
 const [op,id]=action.split(':')
 if(letterAction(op,id))return
 if(op==='cycle')return switchCycle(id)
 if(op==='panel')return changePanel(id)
 if(op==='delivery')return showDelivery(items.find(x=>x.id===id))
 if(op==='search')return search()
 if(op==='doc')return openDocument(selected.docs?.[id])
 if(op==='syncInfo')return modal('本地数据','<div class="stack"><p>Meegle · '+esc(data.updated.replace('T',' '))+'</p><p>'+items.length+' 项可见需求，'+items.filter(x=>x.mine).length+' 项由你参与。按账号和空间保存笔记与手改草稿，数据只保留在这台 Mac。</p><p>'+(native?'工作台启动时检查快照，过期后尝试同步。':'这是离线快照。打开 Mac 应用可重新同步。')+'</p>'+(native?button('sync','同步 Meegle','primary'):'')+'</div>')
 if(op==='source'||op==='detail'||op==='item')return modal('需求依据',details(items.find(x=>x.id===id)||selected))
 if(op==='copyDraft'){
   if(!record.draft&&snapshotWarning(data))$('draft').value=manualSuggestion()
   return copy('draft')
 }
 if(op==='copyBrief')return copy('brief')
 if(op==='generate'||op==='rebrief'){
  const key=op==='generate'?'draft':'brief'
  overwriteTarget={record,key}
  if(record[key])return modal('保留手改内容？','<p>重新生成会替换当前文本。</p><div class="actions">'+button('overwrite:'+key,'替换','primary')+button('close','取消','plain')+'</div>')
  run('overwrite:'+key);return
 }
 if(op==='overwrite'&&(overwriteTarget?.record!==record||overwriteTarget.key!==id))return
 closeDialog()
 if(op==='close')return
 if(op==='sync'){
   if(!native||busy)return
   busy=true;navigation();toast('正在只读同步 Meegle…');native.postMessage({op:'sync'});return
 }
 if(op==='select'){pick(items.find(x=>x.id===id));page='继续';persist()}
 if(op==='nav'){page=id;filter='全部';if(page==='回答'&&!manual&&!currentLetter())activeLetter=letters[0]?.id}
 if(op==='nav'&&page==='回答')researchInbox()
 if(op==='nav'||op==='select')refreshDelivery()
 if(op==='filter')filter=id
 if(op==='overwrite'){delete record[id];persist(id,true)}
 render()
 if(['nav','select'].includes(op))window.scrollTo(0,0)
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-do]');if(b)run(b.dataset.do)})
document.addEventListener('input',e=>{
 const key=e.target.id
 if(key==='mailDraft'&&currentLetter()){
   const first=!drafts.has(activeLetter)
   drafts.set(activeLetter,e.target.value)
   window.workthreadWeb?.change(activeLetter,'mail',e.target.value)
   if(first)updateAnswer()
   return
 }
 if(!['note','draft','question','brief'].includes(key))return
 record[key]=e.target.value
 if(key==='brief')$('briefNotice').textContent=briefNotice()
 if(key==='question'){
   if(!record.draft)$('draft').value=manualSuggestion()
   clearTimeout(questionDelay)
   questionDelay=setTimeout(()=>{if(page==='回答'&&!currentLetter())researchInbox()},350)
 }
 persist(key)
})
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();search()}})
window.receive=(snapshot)=>{
 busy=false
 if(!snapshot){
   data.syncFailed=true
   navigation()
   if(!currentLetter()&&$('draft')&&!record.draft)$('draft').value=manualSuggestion()
   else updateAnswer()
   toast('未能完成同步，保留上次快照')
   return
 }
 const prior=selected.id
 const same=data.account===snapshot.account
 const active=document.activeElement.id
 const caret=document.activeElement.selectionStart
 closeDialog()
 if(same&&data.cycleId!==snapshot.cycleId){choices.clear();filter='全部'}
 if(!same){resetInbox();page='现在';load(snapshot,{})}
 else{state.selected=prior;invalidateContext();load(snapshot,state);researchInbox()}
 refreshDelivery();render()
 if(same&&selected.id===prior&&$(active)&&caret!=null){$(active).focus();$(active).setSelectionRange(caret,caret)}
 toast('已同步 '+items.length+' 项需求')
}
window.boot=(snapshot,saved,preview=false)=>{
 closeDialog()
 clearTimeout(questionDelay);filter='全部';page='现在'
 resetInbox();busy=false;load(snapshot,saved);render();if(!preview)refreshDelivery()
}
window.addEventListener('focus',()=>{if(data)refreshDelivery()})
if(data)window.boot(data)
window.startSync=()=>{
 busy=true
 if(!data){$('view').innerHTML=card('正在从 Meegle 读取你的需求…');return}
 navigation()
}
window.syncError=()=>{
 if(data)return window.receive(null)
 $('view').innerHTML=card('<p>无法读取 Meegle，请核对本机登录状态与迭代范围。</p>'+button('retry','重试','primary'))
 $('view').querySelector('button').onclick=()=>native.postMessage({op:'sync'})
}
