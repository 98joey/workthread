import {deliver} from '../lib/deliver.mjs'
import {reattach} from '../lib/reattach.mjs'
import {protection} from '../lib/protection.mjs'
export default defineBackground(() => {
  const pair=(async()=>{
    const seed=globalThis.workthreadPair
    if(seed)await chrome.storage.local.set({desktopPair:seed})
    return (await chrome.storage.local.get('desktopPair')).desktopPair
  })().catch(()=>null)
  chrome.runtime.onInstalled.addListener(()=>{reattach(chrome).catch(()=>{})})
  chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true})
  const protect=protection(chrome.tabs,chrome.storage.session)
  chrome.tabs.onUpdated.addListener((id,change)=>{
    if(change.status==='loading')protect(id,false).catch(()=>{})
  })
  chrome.tabs.onRemoved.addListener(id=>protect(id,false,true).catch(()=>{}))
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
    if(['inbox','hello'].includes(msg.type)&&sender.tab?.id&&sender.frameId===0&&
        /^https:\/\/([a-z0-9-]+\.)+feishu\.cn\/next\/messenger/.test(sender.url)){
      pair.then(conf=>deliver(msg,conf,chrome.runtime.id)).then(reply,()=>reply({ok:false}))
      return true
    }
    if(msg.type!=='badge'||!sender.tab?.id||sender.frameId!==0)return
    const tabId=sender.tab.id
    chrome.action.setBadgeBackgroundColor({tabId,color:msg.gap?'#996313':'#0064ce'})
    chrome.action.setBadgeText({tabId,text:msg.gap?'!':msg.count?String(msg.count):''})
    protect(tabId,msg.watching).then(()=>reply(true),()=>reply(false))
    return true
  })
})
