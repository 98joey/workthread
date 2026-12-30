// Keep only fingerprints and queue references while a chat is absent from the list.
// Recovery is bounded by an observed unread count and an exact, unique tail match.
import {fingerprint} from './fingerprint.mjs'

const keyOf=m=>fingerprint(JSON.stringify([m.group?m.sender||'':'',m.text]))
export function backlog(){
  const pending=new Map()
  return {
    record(m,item,signal){
      if(m.active||!m.unread||m.self)return
      const prior=pending.get(m.id)
      if(!item&&!signal&&!prior)return
      const count=Math.min(m.unread,100)
      const entries=(prior?.entries||[]).slice(-(count-1))
      if(count===1)entries.length=0
      entries.push({key:keyOf(m),item})
      pending.set(m.id,{entries,count,at:Date.now()})
      if(pending.size>600)pending.delete(pending.keys().next().value)
    },
    has:id=>pending.has(id),
    recover(id,rows,accept){
      const span=pending.get(id)
      if(!span||!rows.length)return
      if(Date.now()-span.at>1800000){pending.delete(id);return}
      const end=span.entries.at(-1).key
      const last=rows.at(-1)
      if(!last||last.self||keyOf(last)!==end)return
      if(rows.filter(m=>m&&keyOf(m)===end).length!==1)return
      const window=rows.slice(-span.count)
      if(window.length!==span.count||window.some(m=>!m||m.self||!m.row||m.id!==id))return
      const links=new Map()
      let index=window.length-1
      for(const entry of [...span.entries].reverse()){
        while(index>=0&&keyOf(window[index])!==entry.key)index--
        if(index<0)return
        links.set(index--,entry.item)
      }
      pending.delete(id)
      window.forEach((m,i)=>accept(m,links.get(i)))
      return window.length
    },
    reset(){pending.clear()}
  }
}
