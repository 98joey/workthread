import {mountQuiet} from '../../lib/quiet.mjs'
import {mount} from '../../lib/multi-panel.mjs'
const quiet=mountQuiet(chrome)
const current=async()=> (await chrome.tabs.query({active:true,currentWindow:true}))[0]?.id
const app=mount(async (msg,id)=>{
  const tab=await current()
  if(!tab||(id&&tab!==id))throw Error('Wrong tab')
  const response=await chrome.tabs.sendMessage(tab,msg)
  if(await current()!==tab||!response)throw Error('Unavailable')
  quiet(response.origin)
  return {...response,tab}
})
chrome.tabs.onActivated.addListener(()=>{quiet('');app.reset()})
window.addEventListener('pagehide',()=>{quiet('');app.reset()})
setInterval(()=>app.refresh(),900)
app.refresh()
