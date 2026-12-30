// Forward only the approved queue. Neither settings nor drafts leave the extension.
export function envelope(box,session,threadFor=()=>""){
  return (box?.snapshot().list||[]).map(m=>({
    id:session+'/'+m.id,
    thread:!m.source||m.source.startsWith('notice:')||m.notification?'':threadFor(m.source),
    name:m.name.slice(0,120),sender:(m.sender||'').slice(0,100),
    text:m.blocked||m.stale?'':m.text.slice(0,500),kind:m.kind,
    origin:m.notification?'通知':m.preview?'摘要':'正文',
    blocked:!!(m.blocked||m.stale),sample:!!m.sample,replay:m.replay,stamp:m.stamp
  }))
}
export function desktop(push){
  // Ephemeral IDs preserve conversation boundaries without disclosing the original feed ID.
  const threads=new Map()
  let lastSession=''
  function threadFor(source){
    if(!threads.has(source))threads.set(source,crypto.randomUUID())
    return threads.get(source)
  }
  let hash='',last=0,latest,pending=false,success=false
  async function send(){
    if(pending)return
    pending=true
    while(latest){
      const packet=latest
      latest=null
      try{success=!!(await push(packet))?.ok}catch{success=false}
    }
    pending=false
  }
  return {
    get connected(){return success},
    update(scope,box,session){
      if(!scope)return
      if(lastSession!==session){threads.clear();lastSession=session}
      const rows=envelope(box,session,threadFor)
      const active=new Set(rows.map(m=>m.thread))
      for(const [key,value] of threads)if(!active.has(value))threads.delete(key)
      // Bounded displacement IDs distinguish capacity pressure from explicit removal.
      const evicted=(box?.evicted?.()||[]).map(id=>session+'/'+id)
      const signature=JSON.stringify([scope,!!box,rows,evicted])
      if(signature===hash&&Date.now()-last<(success?30000:10000))return
      hash=signature;last=Date.now()
      latest={type:'inbox',scope,live:!!box,rows,evicted}
      send()
    }
  }
}
