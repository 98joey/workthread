import {fingerprint} from './fingerprint.mjs'

// Only current registration, only notifications created during this session.
// No closing, no click dispatch, no retention of bodies or Notification objects.
export function persistent(start=Date.now()){
  const seen=new Set()
  let pending=false
  return async function collect(sw,consume){
    if(pending||!sw?.getRegistration)return
    pending=true
    try{
      const registration=await sw.getRegistration()
      if(!registration?.getNotifications)return
      const batch=await registration.getNotifications()
      const counts=new Map()
      for(const n of batch){
        if(!Number.isFinite(n.timestamp)||n.timestamp<start||n.timestamp>Date.now()+1000)continue
        const hash=fingerprint(JSON.stringify([n.timestamp,n.tag,n.title,n.body]))
        const count=(counts.get(hash)||0)+1
        counts.set(hash,count)
        const key=hash+'-'+count
        if(seen.has(key))continue
        seen.add(key)
        if(seen.size>1000)seen.delete(seen.values().next().value)
        consume(JSON.stringify({title:n.title,body:n.body}))
      }
    }finally{pending=false}
  }
}
