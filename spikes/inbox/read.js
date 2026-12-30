// Self-contained browser reader. A single explicitly selected one-to-one conversation.
function observeChat(title) {
  const header = document.querySelector('.chatWindow_chatName')
  const valid = () => title && header?.isConnected && header.getClientRects().length &&
    document.querySelectorAll('.chatWindow_chatName').length === 1 && header.innerText.trim() === title
  if (!valid()) throw Error('Check selected chat')
  const rows = () => [...document.querySelectorAll('.messageItem-wrapper[data-id]')]
    .filter(r => r.getClientRects().length && r.querySelector('.message-is-p2p'))
  const first = rows()
  if (!first.length) throw Error('No direct message rows')
  const baseline = new Set(first.map(r => r.dataset.id))
  const queue = new Map()
  let tail = first.at(-1).dataset.id
  let gap = false, stopped = false
  function read(r) {
    if (!r.dataset.id || !r.querySelector('.message-not-self') || r.querySelector('.message-self')) return
    const body = r.querySelector('.message-content')
    if (!body || body.querySelector('a,img,video,iframe,.referencePreviewTitle__name') ||
        r.querySelector('.referencePreviewTitle__name')) return
    const text = body.innerText.trim()
    if (!text || text.length>500 || /https?:|@|\d{7}|密码|验证码|密钥|token|secret/i.test(text)) return
    return {id:r.dataset.id, text}
  }
  function scan(){
    if(!valid()) return stop()
    const entries=rows()
    const i=entries.findIndex(r=>r.dataset.id===tail)
    if (i<0 || document.hidden){gap=true;return}
    for(const row of entries.slice(i+1)){
      const item=read(row)
      if(item && !baseline.has(item.id)) queue.set(item.id,item)
    }
    tail=entries.at(-1).dataset.id
  }
  const observer=new MutationObserver(scan)
  observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-id']})
  const hidden=()=>{if(document.hidden)gap=true}
  document.addEventListener('visibilitychange',hidden)
  function stop(){
    observer.disconnect()
    document.removeEventListener('visibilitychange',hidden)
    stopped=true
    queue.clear()
  }
  setTimeout(stop,60000)
  return {
    sample(){
      if(stopped||!valid())return null
      for(const row of [...first].reverse()){
        if(!row.isConnected)continue
        const m=read(row)
        if(m)return {...m,history:true}
      }
    },
    drain(){
      if(stopped||!valid()){stop();return {gap:true,items:[]}}
      scan()
      const items=[]
      for(const row of rows()){
        if(!queue.has(row.dataset.id)) continue
        const item=read(row)
        if(item) items.push(item)
      }
      if(items.length!==queue.size)gap=true
      queue.clear()
      return {gap,items}
    },stop
  }
}
