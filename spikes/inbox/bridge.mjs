// Invoke in an ego-browser task with a verified source and a dedicated local Workthread page.
// No networking, storage, chat navigation or sending here. Caller supplies reviewed scripts.
export async function bridge({source,dest,reader,panel,title,history=false,seconds=15,onReady}) {
  if(!title || !Number.isInteger(seconds) || seconds<1 || seconds>55) throw Error('Invalid scope')
  const local='http://127.0.0.1:18272/'
  if(await dest.url()!==local)throw Error('Wrong destination')
  await dest.evaluate('window.testReceive=('+panel+')();true')
  const stats={history:0,newRows:0,repeats:0,gap:false}
  try {
    await source.evaluate('window.workthreadReader=('+reader+')('+JSON.stringify(title)+');true')
    if(onReady)await onReady()
    const end=Date.now()+seconds*1000
    let first=true
    while(Date.now()<end){
      const batch=await source.evaluate(replay=>{
        const r=window.workthreadReader
        const out=r.drain()
        if(replay){
          const sample=r.sample()
          if(sample)out.items.unshift(sample)
        }
        return out
      },first&&history)
      first=false
      if(batch.gap){stats.gap=true;break}
      for(const m of batch.items){
        if(await dest.url()!==local)throw Error('Destination changed')
        const inserted=await dest.evaluate(m=>{
          if(location.href!=='http://127.0.0.1:18272/')throw Error('Destination changed')
          return window.testReceive(m)
        },m)
        if(!inserted)stats.repeats++
        else if(m.history)stats.history++
        else stats.newRows++
      }
      await new Promise(resolve=>setTimeout(resolve,350))
    }
  } finally {
    await source.evaluate(()=>{window.workthreadReader?.stop();delete window.workthreadReader})
  }
  return stats
}
