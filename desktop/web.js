// The page owns its position and focus. Only changes to individual fields cross windows.
window.workthreadWeb=(()=>{
  const token=document.querySelector('meta[name="workthread"]').content
  const mac=window.webkit?.messageHandlers?.workthread
  const edits=new Map()
  const fields=['draft','note','brief','question']
  let epoch,rev,scope={},saved={},mail={},minVersion=0,generation=0,controller
  const notice=document.getElementById('connection')
  const signal=text=>{notice.textContent=text;notice.hidden=!text}
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  async function rpc(msg,signal){
    const r=await fetch('/rpc',{method:'POST',mode:'same-origin',credentials:'omit',redirect:'error',
      headers:{'Content-Type':'application/json','X-Workthread':token},body:JSON.stringify(msg),
      signal:signal||AbortSignal.timeout(63000),keepalive:msg.op==='edit'})
    if(r.status===403&&!edits.size){location.reload();throw Error()}
    if(!r.ok)throw Error()
    return r.json()
  }
  function local(id,field){
    return field==='mail'?mail.edits?.[id]:saved.records?.[id]?.[field]
  }
  function change(id,field,value){
    const k=field+':'+id
    if(edits.has(k)){edits.get(k).value=value;return}
    const entry={value,base:local(id,field),account:scope.account}
    edits.set(k,entry)
    flush(k,id,field,entry)
  }
  async function flush(k,id,field,entry){
    while(edits.get(k)===entry){
      const {value,base}=entry
      try{
        const result=await rpc({...scope,epoch,op:'edit',id,field,base,value:value??'',remove:value==null})
        if(edits.get(k)!==entry)return
        if(result.conflict){
          entry.conflict=true
          signal('两端同时编辑 · 点此核对')
          return
        }
        minVersion=Math.max(minVersion,result.version)
        entry.base=value
        if(field==='mail'){mail.edits??={};mail.edits[id]=value}
        else{saved.records??={};saved.records[id]??={};saved.records[id][field]=value}
        if(value===entry.value){
          edits.delete(k)
          if(!edits.size)signal('')
          return
        }
      }catch{
        signal('有更改尚未保存 · 正在重试')
        await wait(2500)
      }
    }
  }
  notice.onclick=()=>{
    const pair=[...edits].find(([,entry])=>entry.conflict)
    if(!pair)return
    const [k,entry]=pair, i=k.indexOf(':'),field=k.slice(0,i),id=k.slice(i+1)
    modal('保留哪一份？','<p>另一窗口</p><textarea readonly>'+esc(local(id,field))+'</textarea><p>本窗口</p><textarea readonly>'+esc(entry.value)+'</textarea><div class="actions"><button id="useRemote">采用另一份</button><button class="primary" id="useLocal">保留本窗口</button></div>')
    const remote=local(id,field)
    $('useRemote').onclick=()=>{
      edits.delete(k);closeDialog();if(!edits.size)signal('')
      mergeSaved(saved);mergeMail(mail);render()
    }
    $('useLocal').onclick=()=>{
      closeDialog();entry.base=remote;entry.conflict=false
      flush(k,id,field,entry)
    }
  }
  function mergeSaved(next){
    saved=next
    let changed=false
    for(const x of items){
      const rec=state.records[x.id]??={}
      for(const key of fields){
        if(edits.has(key+':'+x.id))continue
        const value=local(x.id,key)??(key==='brief'?undefined:'')
        if(rec[key]===value)continue
        rec[key]=value
        if(x===selected)changed=true
      }
    }
    if(!changed)return
    for(const key of fields){
      const input=$(key)
      if(!input||edits.has(key+':'+selected.id))continue
      const value=key==='brief'?record.brief??brief():key==='draft'?record.draft||manualSuggestion():record[key]
      if(input.value!==value)input.value=value
    }
    if($('briefNotice'))$('briefNotice').textContent=briefNotice()
  }
  function mergeMail(next){
    if(!next)return
    mail=next
    const incomingEdits=next.edits||{}
    const before=drafts.get(activeLetter)
    for(const k of edits.keys()){
      if(!k.startsWith('mail:'))continue
      const id=k.slice(5)
      if(!next.live||!(id in incomingEdits||next.evicted?.includes(id)||next.rows.some(m=>m.id===id&&!m.blocked)))edits.delete(k)
    }
    for(const id of new Set([...drafts.keys(),...Object.keys(incomingEdits)])){
      if(edits.has('mail:'+id)||dismissed.has(id))continue
      if(id in incomingEdits)drafts.set(id,incomingEdits[id])
      else drafts.delete(id)
    }
    window.incoming(next.rows,next.live,next.evicted)
    if($('mailDraft')&&before!==drafts.get(activeLetter)&&currentLetter()){
      $('mailDraft').value=drafts.get(activeLetter)??resultFor(currentLetter()).text
      updateAnswer()
    }
  }
  function apply(frame){
    if(frame.rev<minVersion){rev=frame.rev;return}
    if(frame.rev===rev){
      if(frame.online&&mail.live){
        lastDelivery=Date.now()
        if(!connected){connected=true;navigation()}
      }
      return
    }
    const first=!data||frame.snapshot&&scope.account!==frame.snapshot.account
    if(frame.snapshot){
      epoch=frame.epoch
      const snapshot=frame.snapshot
      scope={account:snapshot.account,cycleId:snapshot.cycleId||''}
      if(first){
        edits.clear();mail={}
        window.boot(snapshot,structuredClone(frame.saved))
      }else window.receive(snapshot)
    }
    if(data&&frame.saved){
      mergeSaved(frame.saved)
      if(frame.mail)mergeMail(frame.mail)
      if(!frame.online&&connected){connected=false;navigation()}
    }
    if(frame.busy&&!busy)window.startSync()
    if(!frame.busy&&frame.failed&&(!data||!data.syncFailed||busy))window.syncError()
    rev=frame.rev
  }
  async function watch(){
    const run=++generation
    controller?.abort()
    controller=new AbortController()
    while(run===generation){
      try{
        const result=await rpc({...scope,epoch,rev,op:'watch'},AbortSignal.any([controller.signal,AbortSignal.timeout(32000)]))
        if(run!==generation)return
        apply(result)
        if(!edits.size)signal('')
      }catch{
        if(run!==generation)return
        if(!edits.size)signal('正在重新连接…')
        await wait(1800)
      }
    }
  }
  function postMessage(m){
    switch(m.op){
      case 'save':
        if(m.field)change(selected.id,m.field,m.remove?undefined:record[m.field])
        else if(m.selected)rpc({...scope,epoch,op:'select',item:selected.id}).catch(()=>toast('未保存当前选择'))
        return
      case 'scope':
        if(edits.size)return toast('更改保存后即可切换')
        scope={account:m.account,cycleId:m.cycleId};epoch=rev=undefined;watch();return
      case 'copy':
        if(mac)mac.postMessage(m)
        else navigator.clipboard.writeText(m.text).then(()=>toast('已复制到剪贴板'),()=>toast('请允许复制或手动复制'))
        return
      case 'open':
        if(mac)mac.postMessage(m)
        else window.open(m.url,'_blank','noopener,noreferrer')
        return
      case 'sync':
        rpc({op:'sync'}).catch(()=>window.syncError())
        return
      default:
        rpc({...m,...scope,epoch}).then(value=>window.contextResult(m.request,value),
                                        ()=>window.contextResult(m.request,null))
    }
  }
  window.addEventListener('beforeunload',e=>{if(edits.size){e.preventDefault();e.returnValue=true}})
  window.addEventListener('pageshow',e=>{if(e.persisted)watch()})
  window.addEventListener('online',watch)
  window.addEventListener('DOMContentLoaded',watch)
  return {postMessage,change}
})()
