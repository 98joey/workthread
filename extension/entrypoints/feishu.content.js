import {reader} from '../lib/reader.mjs'
export default defineContentScript({
  matches:['https://*.feishu.cn/next/messenger*'],
  main(ctx){
    globalThis.__workthreadInstalled=true
    const invoke=reader(async data=>{
      if(ctx.isInvalid)return false
      try{return await chrome.runtime.sendMessage({type:'badge',...data})}
      catch{return false}
    },chrome.storage.local,ctx,async packet=>{
      if(ctx.isInvalid)return
      try{return await chrome.runtime.sendMessage(packet)}catch{return}
    })
    const receive=(msg,sender,respond)=>{
      if(ctx.isInvalid||sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL('sidepanel.html'))return
      invoke(msg).then(value=>{if(ctx.isValid)respond(value)},()=>{if(ctx.isValid)respond(null)})
      return true
    }
    chrome.runtime.onMessage.addListener(receive)
    ctx.onInvalidated(()=>{
      globalThis.__workthreadInstalled=false
      if(chrome.runtime?.id)chrome.runtime.onMessage.removeListener(receive)
    })
  }
})
