import {names} from './monitor.mjs'
export function mount(send){
  const $=id=>document.getElementById(id)
  function el(tag,text='',className=''){
    const n=document.createElement(tag)
    n.textContent=text;n.className=className
    return n
  }
  function button(label,fn,style){
    const b=el('button',label,style);b.onclick=fn;return b
  }
  let state={},selected,revision=0,previous='',timer,busy=0
  function toast(text){$('toast').textContent=text;clearTimeout(timer);timer=setTimeout(()=>$('toast').textContent='',2200)}
  function reset(){
    document.querySelector('dialog')?.close();revision++;state={};selected=null;previous=''
    for(const id of ['queue','detail','channel','health','toast'])$(id).replaceChildren()
    $('stop').hidden=true
  }
  async function act(op='state',id,value){
    if(op==='state'&&busy)return
    const seq=++revision
    busy++
    try{
      const s=await send({op,id,value,session:state.session,expected:state.scope},op==='state'?null:state.tab)
      if(seq!==revision)return
      if((op==='state'||op==='edit')&&JSON.stringify(s)===JSON.stringify(state))return
      if(state.session!==s.session||s.tab!==state.tab){document.querySelector('dialog')?.close();selected=null;previous='';filter='全部'}
      state=s
      if(op==='replay'&&s.replayed){selected=s.replayed;filter='全部'}
      render()
    }catch{
      if(seq!==revision)return
      reset()
      $('channel').append(el('b','打开飞书网页版'),el('p','请切到飞书消息页，扩展更新后需刷新一次飞书。','meta'))
    }finally{busy--}
  }

  let filter='全部'
  const kinds={priority:'优先 @我',mention:'@我',signal:'提及待核对',dm:'私聊',group:'关注群'}
  $('stop').onclick=()=>confirm('删除该账号的监听设置、来信和草稿？')&&act('stop')
  function settings(){
    const p=state.settings,dlg=el('dialog'),groups=new Map(p.groups.map(g=>[g.id,g]))
    dlg.onclose=()=>dlg.remove()
    function input(label,values){
      const l=el('label',label),field=el('textarea')
      field.value=values.join('，');field.rows=2;l.append(field);dlg.append(l);return field
    }
    dlg.append(el('h2','监听范围'),el('p','私聊和所有可识别的 @我 始终收取。多个名字用逗号隔开。','meta'))
    const aliases=input('我的群昵称或显示名',p.aliases)
    const members=input('这些人 @我 时排在最前',p.members)
    dlg.append(el('b','关注群'),el('p','勾选后也收普通消息。这里列出已关注的群和最近识别到的群。','meta'))
    const options=new Map(groups)
    for(const g of state.available)if(g.group)options.set(g.id,g)
    for(const {id,name} of options.values()){
      const l=el('label'),box=el('input')
      box.type='checkbox';box.checked=groups.has(id)
      box.onchange=()=>box.checked?groups.set(id,{id,name}):groups.delete(id)
      l.append(box,document.createTextNode(' '+name));dlg.append(l)
    }
    const bar=el('div','','bar')
    bar.append(button('取消',()=>dlg.close()),button('保存',()=>{
      dlg.close();act('save',null,{groups:[...groups.values()],aliases:names(aliases.value),members:names(members.value)})
    }))
    dlg.append(bar);document.body.append(dlg);dlg.showModal()
  }
  function render(){
    const s=state,c=$('channel'),q=$('queue'),d=$('detail'),h=$('health')
    c.replaceChildren();h.replaceChildren();q.replaceChildren()
    $('stop').hidden=!s.session
    if(!s.session){
      d.replaceChildren()
      c.append(el('b',s.scope?'集中看需要你回应的消息':'等待飞书账号'),el('p',s.notice||'仅在本机处理网页已加载的消息。启用后自动恢复，保存群和名字，刷新会清空来信与草稿。','meta'))
      if(s.scope)c.append(button('启用自动监听',()=>act('start'),'primary'))
      return
    }
    const p=s.settings
    if(p.paused){d.replaceChildren();c.append(el('b','已暂停'),button('继续监听',()=>act('pause')));return}
    c.append(el('b',s.lost?'等待会话列表':'监听中 · '+s.list.length+' 条记录'),el('p','全部私聊 · '+p.groups.length+' 个关注群 · 所有可识别的 @我','meta'))
    c.append(el('small',s.permission==='granted'?'列表外 · 可接收网页通知摘要':'列表外 · 网站通知未获允许，仅能等待页面补收'))
    if(s.permission==='granted'){
      const toggle=button(p.quiet===false?'开启入队静默':'入队静默已开 · '+s.quietCount+' 条',()=>act('quiet'))
      toggle.title='仅已收妥的网页消息不弹窗。点击切换，系统独立通知不受影响。'
      c.append(el('br'),toggle)
    }
    if(s.desktop)c.append(el('small','已连接 Mac 工作台'))
    if(s.workerCount)c.append(el('p','已从后台通知补收 '+s.workerCount+' 条','meta'))
    if(s.recovered)c.append(el('small','已补收 '+s.recovered+' 条正文'))
    const actions=el('div','','bar')
    actions.append(button('监听范围',settings),button('查看最近来信',()=>act('replay')),button('暂停',()=>confirm('暂停会清空来信和草稿，保留设置。继续吗？')&&act('pause')))
    c.append(actions)
    if(!p.aliases.length)c.append(button('补充我的群昵称，帮助识别 @我',settings))
    if(s.lost||s.missed||s.hint)h.append(el('p',s.lost?'列表不可见，恢复后自动继续。':'部分消息可能未显示，请以飞书为准。'),button('知道了',()=>act('ack')))
    if(s.protectionFailed)h.append(el('p','标签页保护暂不可用，仍在读取网页。'))
    if(s.notice)h.append(el('p',s.notice))
    const tabs=el('div','','choices')
    for(const f of ['全部','@我','私聊','关注群'])tabs.append(button(f,()=>{filter=f;selected=null;render()},f===filter?'selected':''))
    c.append(tabs)
    const list=s.list.filter(x=>filter==='全部'||filter===kinds[x.kind]||filter==='@我'&&['priority','signal'].includes(x.kind))
    const m=list.find(x=>x.id===selected)||list[0]
    for(const x of list){
      const b=button('',()=>{selected=x.id;render()},x===m?'selected':'')
      b.append(el('b',x.name),el('small',(x.sender&&x.sender!==x.name?x.sender+' · ':'')+kinds[x.kind]+(x.recovered?' · 补收':x.replay?' · 回看':'')))
      q.append(b)
    }
    const signature=JSON.stringify([m?.id,m?.notification,m?.preview,m?.stale,m?.options?.length,p.members,p.groups])
    if(previous===signature)return
    previous=signature;d.replaceChildren()
    if(!m){d.append(el('p','暂无符合条件的消息。','meta'));return}
    const card=el('div','','card'),bar=el('div','','bar')
    bar.append(el('small',kinds[m.kind]+(m.notification?' · 通知摘要，待核对':m.preview?' · 列表摘要':' · 会话正文')+' · '+m.priority),button('移除',()=>act('dismiss',m.id)))
    card.append(el('b',m.name+(m.sender&&m.sender!==m.name?' / '+m.sender:'')))
    if(!m.notification&&m.kind!=='dm'&&m.sender&&!p.members.includes(m.sender))card.append(button('优先此人',()=>act('save',null,{...p,members:[...p.members,m.sender]})))
    if(!m.notification&&m.kind!=='dm'&&!p.groups.some(g=>g.id===m.source))card.append(button('关注此群',()=>act('save',null,{...p,groups:[...p.groups,{id:m.source,name:m.name}]})))
    card.append(bar,el('p',m.text,'quote'),el('h2',m.label),el('p',m.why,'meta'))
    if(m.context)card.append(el('p','可能承接上一句「'+m.context+'」','meta'))
    if(m.stale)card.append(el('p',m.stale,'warn'))
    d.append(card)
    if(!m.options){
      if(!m.stale&&!m.blocked)card.append(button('建议回答',()=>{selected=m.id;act('generate',m.id)},'primary'))
      return
    }
    const field=el('textarea'),choices=el('div','','choices'),note=el('small','本地规则 · 首项为推荐，可修改')
    field.value=m.draft;field.maxLength=1500;field.setAttribute('aria-label','回复草稿')
    const highlight=()=>[...choices.children].forEach((b,i)=>b.classList.toggle('selected',field.value===m.options[i].text))
    const save=()=>{m.draft=field.value;m.edited=true;highlight();act('edit',m.id,field.value)}
    field.oninput=save
    m.options.forEach((item,i)=>choices.append(button(item.name,()=>{
      if(!m.options.some(o=>o.text===field.value)&&!confirm('用这条建议替换手写草稿？'))return
      field.value=item.text;save()
    })))
    highlight()
    card.append(el('h2','建议回答'),note,choices,field)
    if(!s.gap&&!m.stale)card.append(button('复制草稿',async()=>{
      try{await navigator.clipboard.writeText(field.value);toast('已复制，未发送')}
      catch{field.select();toast('已选中，请手动复制')}
    },'primary'))
  }
  return {refresh:()=>act(),reset}
}
