// Re-attach after MV3 unpacked reload without navigating, activating or refreshing tabs.
export async function reattach(api){
  const [reader,bridge]=['ISOLATED','MAIN'].map(world=>api.runtime.getManifest().content_scripts
    .find(script=>(script.world||'ISOLATED')===world))
  const tabs=await api.tabs.query({url:reader.matches})
  await Promise.all(tabs.filter(t=>!t.discarded&&t.status==='complete').map(async tab=>{
    const target={tabId:tab.id}
    try{
      const [check]=await api.scripting.executeScript({target,func:()=>({
        valid:location.protocol==='https:'&&location.hostname.endsWith('.feishu.cn')&&location.pathname.startsWith('/next/messenger'),
        active:!!globalThis.__workthreadInstalled
      })})
      if(!check?.result?.valid||check.result.active)return
      const frame={tabId:tab.id,documentIds:[check.documentId]}
      await api.scripting.executeScript({target:frame,world:'MAIN',files:bridge.js})
      await api.scripting.executeScript({target:frame,world:'ISOLATED',files:reader.js})
    }catch{
      // The document may already have navigated. Never reload or focus it.
      await api.action.setBadgeText({tabId:tab.id,text:'!'}).catch(()=>{})
    }
  }))
}
