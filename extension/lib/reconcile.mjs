// Keep only fingerprints and queue references while a chat is absent from the list.
// The last observed preview bounds the unread window. Newer rows may already be visible.
import {fingerprint} from './fingerprint.mjs'

const keyOf=m=>fingerprint(JSON.stringify([m.group?m.sender||'':'',m.text]))
export function backlog(){
  const pending=new Map()
  return {
    record(m,item,signal,delta=0){
      if(m.active||!m.unread||m.self)return
      const prior=pending.get(m.id)
      if(!item&&!signal&&!prior)return
      const count=Math.min(m.unread,100)
      // Only increases since a known baseline are evidence of live arrivals.
      const live=Math.min(count,(prior?.live||0)+Math.max(0,delta))
      const entries=(prior?.entries||[]).slice(-(count-1))
      if(count===1)entries.length=0
      entries.push({key:keyOf(m),item})
      pending.set(m.id,{entries,count,live,at:Date.now()})
      if(pending.size>600)pending.delete(pending.keys().next().value)
    },
    has:id=>pending.has(id),
    recover(id,rows,accept,follow){
      const span=pending.get(id)
      if(!span||!rows.length)return
      if(Date.now()-span.at>1800000){pending.delete(id);return}
      const key=span.entries.at(-1).key
      let end=-1
      for(const [i,m] of rows.entries()){
        if(!m||keyOf(m)!==key)continue
        if(end!==-1)return
        end=i+1
      }
      if(end<span.count)return
      const window=rows.slice(end-span.count,end)
      const newer=rows.slice(end)
      if(window.some(m=>!m||m.self||!m.row||m.id!==id))return
      if(newer.length&&(!follow||newer.some(m=>!m?.row||m.id!==id)))return
      const links=new Map()
      let index=window.length-1
      for(const entry of [...span.entries].reverse()){
        while(index>=0&&keyOf(window[index])!==entry.key)index--
        if(index<0)return
        links.set(index--,entry.item)
      }
      pending.delete(id)
      window.forEach((m,i)=>accept(m,links.get(i),window.length-1-i,i<window.length-span.live))
      for(const [i,m] of newer.entries())follow(m,i)
      return window.length
    },
    reset(){pending.clear()}
  }
}
