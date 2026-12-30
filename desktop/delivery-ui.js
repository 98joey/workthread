// Update only this section. An evidence refresh must not re-create a focused editor.
function deliveryFor(x){
  return deliveryView(x,packets.get(x.id)?.pack)
}
function serviceStates(s){
  if(!s.production)return [s.state]
  const production='生产记录'+s.production
  return s.priority>1?[production,s.state]:[s.state,production]
}
function deliveryGlance(x){
  const record=packets.get(x.id),d=deliveryFor(x)
  const title=d.gates[0]?.hard?'阻塞项':d.gates.length?'待核对':'下一步'
  const counts=[d.services.length?d.services.length+' 个服务':'',d.configs.length?d.configs.length+' 组配置':'',
    d.steps.length?d.steps.length+' 步':''].filter(Boolean).join(' · ')
  const label=record&&!record.pack?'正在核对交付记录…':counts||'查看分工与交付依据'
  return button('delivery:'+x.id,'<div class="grow"><small>'+esc(title)+'</small><strong>'+esc(d.next)+'</strong><span>'+
    esc(label)+'</span></div>'+icon('next'),'glance'+(d.gates.length?' attention':''))
}
function deliverySheet(x,tab='进展'){
  const d=deliveryFor(x),record=packets.get(x.id)
  const source=n=>n?d.source+' · 第 '+n+' 行':''
  const block=(title,body,empty)=>'<section><h3>'+esc(title)+'</h3>'+(body||'<small>'+esc(empty)+'</small>')+'</section>'
  const line=(left,right,sub,tone='')=>'<div class="deliveryLine">'+split('<strong>'+esc(left)+'</strong>','<span class="'+tone+'">'+esc(right)+'</span>')+
    (sub?'<small>'+esc(sub)+'</small>':'')+'</div>'
  const when=record&&!record.pack?'正在核对…':d.checked?'核对于 '+sourceTime(d.checked):'仅有局部记录'
  const lead=d.gates[0]
  const why=[lead?.hard?'阻塞':lead?'待核实':'',lead?.owner&&'可联系 '+lead.owner,lead?.via].filter(Boolean).join(' · ')
  const top='<div class="deliveryTitle"><small>'+esc(x.title)+'</small><h2>'+esc(d.next)+'</h2><p>'+esc(why||d.overview||'按已找到的交付依据整理')+'</p></div>'
  const blockers=d.gates.slice(1).filter(g=>!g.service).map(g=>line(g.label,g.hard?'阻塞':'待核实',[g.owner?'可联系 '+g.owner:'',g.via].filter(Boolean).join(' · '),'danger')).join('')
  const services=d.services.map(s=>{
    const [primary,secondary]=serviceStates(s)
    const proof=[secondary,s.check?.platform,s.check?.day,s.check?.version,s.branch,s.mr&&'MR !'+s.mr.iid+' → '+s.mr.target,
      s.candidate?'相关提交 '+s.matched+' · 分支头 '+s.sha:s.sha,s.via||source(s.line),
      s.production?'生产回执 '+sourceTime(s.receipt):''].filter(Boolean)
    const tone=s.priority||s.check?.state==='confirmation'?'danger':s.check?.result==='success'?'good':''
    return line(s.name,primary,proof.join(' · '),tone)
  }).join('')
  const configs=d.configs.map(c=>line(c.label,c.action,[c.scope,c.change,c.result?'测试 · '+c.result:'待核对平台',source(c.line)].filter(Boolean).join(' · '))).join('')
  const order=d.steps.map((s,i)=>'<li><span>'+(i+1)+'</span><strong>'+esc(s.label)+'</strong><small>第 '+s.line+' 行</small></li>').join('')
  const team=d.tasks.map(t=>line(t.name,names(t.owners),[t.stage,t.done?'已完成':'未完成'].filter(Boolean).join(' · '))).join('')+
     d.roles.map(([role,owners])=>line(role,names(owners),'')).join('')
  const notes=[when,x.workflowIncomplete?'分工记录不完整':'',d.limited?'服务较多，部分版本待查':'',d.services.length?'已找到 '+d.services.length+' 个服务，生产成功回执覆盖 '+d.completed+' 个':'未取得完整服务清单',
    record?.pack?.docs?.status==='unavailable'?'需求文档暂不可读':''].filter(Boolean).join(' · ')
  const panels={
    进展:(blockers?block('其他待核对项',blockers,''):'')+block('涉及的服务',services,'尚未核实服务清单。'),
    发布顺序:block('方案顺序',order?'<small>'+esc([d.environment,d.source].filter(Boolean).join(' · '))+'</small><ol>'+order+'</ol>':'','方案中未找到明确顺序。'),
    配置:block('配置变更',configs+d.configTasks.map(t=>line(t.name,names(t.owners),'Meegle · '+(t.done?'已完成':'未完成'))).join(''),
      x.config?'单据有配置线索，具体变更待核实。':'尚未取得配置清单。')+
      (configs?'<small>只核对测试配置和字段引用。保存、发布和运行验证分开判断。</small>':''),
    分工:block('协作与分工',team,'暂无参与人记录。')
  }
  const selector='<div class="deliveryTabs pill" role="group" aria-label="交付详情">'+Object.keys(panels).map(k=>
    '<button type="button" data-do="panel:'+k+'" aria-pressed="'+(k===tab)+'" class="'+(k===tab?'on':'')+'">'+k+'</button>').join('')+'</div>'
  return '<div class="deliveryBody" data-item="'+esc(x.id)+'" data-tab="'+esc(tab)+'">'+top+selector+
    Object.entries(panels).map(([k,html])=>'<div data-panel="'+k+'"'+(k===tab?'':' hidden')+'>'+html+'</div>').join('')+
    '<footer>'+esc(notes)+'<br>仅列已发现的记录。流水线结果无法证明当前运行版本。</footer></div>'
}
function changePanel(tab){
  const body=dialog.querySelector('.deliveryBody')
  if(!body)return
  body.dataset.tab=tab
  for(const panel of body.querySelectorAll('[data-panel]'))panel.hidden=panel.dataset.panel!==tab
  for(const b of body.querySelectorAll('.deliveryTabs button')){
    b.classList.toggle('on',b.textContent===tab)
    b.setAttribute('aria-pressed',String(b.textContent===tab))
  }
  dialog.scrollTop=0
}
function showDelivery(x){
  if(!x)return
  if(native)requestItem(x)
  modal('交付详情',deliverySheet(x))
}
function refreshDelivery(){
  if(native&&selected?.mine&&['现在','继续','交接'].includes(page))requestItem(selected)
}
function updateDelivery(x){
  if(selected.id===x.id){
    const glance=$('deliveryGlance')
    if(glance)glance.innerHTML=deliveryGlance(x)
    if($('brief')&&record.brief==null&&document.activeElement!==$('brief'))$('brief').value=brief()
  }
  const body=dialog.querySelector('.deliveryBody')
  if(dialog.open&&body?.dataset.item===x.id){
    const offset=dialog.scrollTop
    body.outerHTML=deliverySheet(x,body.dataset.tab)
    dialog.scrollTop=offset
  }
  if(typeof refreshIssues==='function')refreshIssues()
}
function handoffDelivery(x){
  const d=deliveryFor(x)
  const blockers=d.gates.filter(g=>g.hard),pending=d.gates.filter(g=>!g.hard)
  return [blockers.length?'阻塞 · '+blockers.map(g=>g.label).join('，'):'',
    pending.length?'待核对 · '+pending.map(g=>g.label).join('，'):'',
    ...d.services.map(s=>[s.name,...serviceStates(s)].join(' · ')),
    d.steps.length?'计划顺序 · '+d.steps.map(s=>s.label).join(' → '):'',
    ...d.configs.map(c=>c.label+' · '+(c.result?'测试 · '+c.result:'待核对')),
    '仍需核实生产版本与配置生效范围'].filter(Boolean)
}
