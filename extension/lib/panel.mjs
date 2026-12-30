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
    revision++;state={};selected=null;previous=''
    for(const id of ['queue','detail','channel','health','toast'])$(id).replaceChildren()
    $('stop').hidden=true
  }
  async function act(op='state',id,value){
    if(op==='state'&&busy)return
    const seq=++revision
    busy++
    try{
      const s=await send({op,id,value,session:state.session,expected:state.title},op==='state'?null:state.tab)
      if(seq!==revision)return
      if((op==='state'||op==='edit')&&JSON.stringify(s)===JSON.stringify(state))return
      if(state.session!==s.session||s.tab!==state.tab){selected=null;previous=''}
      state=s
      if(op==='replay'&&s.replayed)selected=s.replayed
      render()
    }catch{
      if(seq!==revision)return
      reset()
      $('channel').append(el('b','打开飞书网页版'),el('p','在当前标签页打开一条已授权的私聊。首次安装后请刷新飞书。','meta'))
    }finally{busy--}
  }
  $('stop').onclick=()=>act('stop')
  function render(){
    const s=state, c=$('channel'), q=$('queue'), d=$('detail'), h=$('health')
    c.replaceChildren();h.replaceChildren();q.replaceChildren()
    $('stop').hidden=!s.session
    if(!s.session){
      d.replaceChildren()
      c.append(el('b',s.title||'请打开一条私聊'),el('p',s.notice||'只在你确认后读取当前私聊可见的纯文本。请先核实对方身份，并滚动到最新消息。','meta'))
      if(s.title)c.append(button('监听当前私聊',()=>act('start'),'primary'))
      return
    }
    c.append(el('b',s.title),el('p',(s.gap?'已暂停':'正在观察')+' · '+s.count+' 条待答'+(s.skipped?' · 已跳过 '+s.skipped+' 条':''),'meta'))
    if(!s.gap)c.append(button('查看最近来信',()=>act('replay')))
    if(s.gap)h.append(el('p',s.gap+'。期间可能漏收，已保留草稿。'),button('我已核对，从当前继续',()=>act('resume')))
    else if(s.hint)h.append(el('p','飞书未读数增加，可能来自其他会话。'),button('知道了',()=>act('ack')))
    if(s.notice)h.append(el('p',s.notice))
    const m=s.list.find(x=>x.id===selected)||s.list[0]
    selected=m?.id
    for(const [i,x] of s.list.entries())q.append(button((x.replay?'回放':x.stale?'待核对':x.label)+' · '+(s.list.length-i),()=>{selected=x.id;render()},x===m?'selected':''))
    const signature=JSON.stringify([m?.id,m?.stale,m?.options?.length,s.gap])
    if(previous===signature)return
    previous=signature
    d.replaceChildren()
    if(!m){d.append(el('p','还没有捕获到需要回复的提问。','meta'));return}
    const card=el('div','','card'),bar=el('div','','bar')
    bar.append(el('small',(m.replay?'历史回放':'来信')+' · '+m.priority),button('移除',()=>act('dismiss',m.id)))
    card.append(bar,el('p',m.text,'quote'),el('h2',m.label),el('p',m.why,'meta'))
    if(m.context)card.append(el('p','可能承接上一句「'+m.context+'」','meta'))
    if(m.stale)card.append(el('p',m.stale,'warn'))
    d.append(card)
    if(!m.options){
      if(!m.stale&&!s.gap)card.append(button('建议回答',()=>act('generate',m.id),'primary'))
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
