// The installer supplies a machine-only pairing to the service worker, never the page.
export async function deliver(packet, pair, id){
  if(!pair || pair.id!==id || pair.scope!==packet.scope)return {ok:false}
  if(packet.type==='hello')return {ok:true,group:pair.group,check:pair.check}
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(pair.key),c=>c.charCodeAt(0)),'AES-GCM',false,['encrypt'])
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const plain=new TextEncoder().encode(JSON.stringify({...packet,account:pair.account,ts:Date.now()}))
  const sealed=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plain)
  const response=await fetch('http://127.0.0.1:19374/inbox',{method:'POST',body:new Blob([iv,sealed]),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(3000)})
  return {ok:response.status===204}
}
