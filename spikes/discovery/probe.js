// Evaluate in the visible test conversation only. Supply a unique test marker, never a real message.
// Returns counters only. No sending, network requests, saved messages or exported identifiers.
function probe({title, marker}) {
  if(!title || !/^WT-[A-Za-z0-9-]{5,}$/.test(marker)) throw Error('Need test scope')
  const valid=()=>{
    const headers=document.querySelectorAll('.chatWindow_chatName')
    return headers.length===1 && headers[0].innerText.trim()===title && !!headers[0].getClientRects().length
  }
  if(!valid()) throw Error('Wrong chat')
  const ids=new Set()
  const stats={samples:0,rows:0,distinct:0,self:0,other:0,unknown:0,stopped:false}
  function collect(){
    if(!valid()) return stop()
    stats.rows=0
    for(const row of document.querySelectorAll('.messageItem-wrapper')){
      if(!row.getClientRects().length || !row.querySelector('.message-content')?.innerText.includes(marker)) continue
      stats.rows++
      stats.samples++
      if(row.dataset.id) ids.add(row.dataset.id)
      stats.distinct=ids.size
      if(row.querySelector('.message-self')) stats.self++
      else if(row.querySelector('.message-not-self')) stats.other++
      else stats.unknown++
    }
  }
  const observer=new MutationObserver(collect)
  function stop(){
    observer.disconnect()
    ids.clear()
    stats.stopped=true
    return {...stats}
  }
  observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-id']})
  setTimeout(stop,15000)
  collect()
  return stop
}
