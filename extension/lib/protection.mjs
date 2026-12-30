// Only undo changes made by this extension. Session storage survives MV3 worker restarts.
export function protection(tabs,store){
  const jobs=new Map()
  async function update(id,on,removed){
    const key='protected-'+id
    if(removed)return store.remove(key)
    const ours=(await store.get(key))[key]
    if(!on&&!ours)return
    let tab
    try{tab=await tabs.get(id)}catch{return store.remove(key)}
    if(on){
      if(!tab.autoDiscardable)return
      await store.set({[key]:true})
      try{await tabs.update(id,{autoDiscardable:false})}
      catch(e){await store.remove(key);throw e}
    }else{
      if(tab.autoDiscardable===false)await tabs.update(id,{autoDiscardable:true})
      await store.remove(key)
    }
  }
  return (id,on,removed=false)=>{
    const job=(jobs.get(id)||Promise.resolve()).catch(()=>{}).then(()=>update(id,on,removed))
    jobs.set(id,job)
    const done=()=>{if(jobs.get(id)===job)jobs.delete(id)}
    job.then(done,done)
    return job
  }
}
