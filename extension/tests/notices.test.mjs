import test from 'node:test'
import assert from 'node:assert/strict'
import {monitor} from '../lib/monitor.mjs'
import {observePage} from '../lib/page-notices.mjs'
import {parseNotice} from '../lib/notices.mjs'

const prefs={members:['小林'],aliases:['小夏'],groups:[{id:'3',name:'周会'}]}
const notice=(title,body,cards=[])=>parseNotice(JSON.stringify({title,body}),prefs,cards)
test('unrendered conversations keep the same scope and priority',()=>{
 const b=monitor()
 for(const [name,text] of [['模拟','今天能测吗'],['周会','甲：开会'],['其他','乙：通知'],['其他','小林：@小夏 可以吗？'],['其他','乙：@小夏 到哪了']]){
   b.ingest(notice(name,text),prefs)
 }
 assert.deepEqual(b.snapshot().list.map(x=>x.kind),['priority','mention','dm','group'])
 assert.ok(b.snapshot().list.every(x=>x.notification))
})
test('ambiguous and malformed payloads are ignored, sensitive notifications masked',()=>{
 assert.equal(notice('周会','甲: 内容',[{name:'周会',id:'4'}]),undefined)
 for(const s of ['null','{','[]','{"title":{}}','x'.repeat(5000)])assert.equal(parseNotice(s,prefs,[]),undefined)
 const b=monitor()
 b.ingest(notice('甲','验证码123456'),prefs)
 assert.ok(!JSON.stringify(b.snapshot()).includes('123456'))
})
test('cross source duplicate in either order merges once, preserving repetitions',()=>{
 for(const reverse of [true,false]){
   const b=monitor(),n=notice('甲','好'),d={id:'a',name:'甲',sender:'',text:'好'}
   for(const m of reverse?[n,n,d,d]:[d,d,n,n])b.ingest(m,prefs)
   assert.equal(b.snapshot().list.length,2)
   assert.ok(b.snapshot().list.every(x=>!x.notification&&x.source==='a'))
 }
})
test('normal page notifications remain native. Denied, inactive and failed events produce nothing',async()=>{
 const win=new EventTarget()
 let ready=false,actions=0
 const payloads=[]
 win.addEventListener('workthread:ready',e=>{if(ready)e.preventDefault()})
 win.addEventListener('workthread:notice',e=>payloads.push(e.detail))
 win.Notification=class {
   static permission='granted'
   constructor(title,{body}){this.title=title;this.body=body}
   close(){actions++}
 }
 win.ServiceWorkerRegistration=class {
   showNotification(title){return title==='fail'?Promise.reject(Error('failed')):Promise.resolve()}
 }
 const Original=win.Notification
 observePage(win)
 const send=()=>new win.Notification('会话',{body:'消息',data:'private'})
 send();ready=true;Original.permission='denied';send()
 assert.equal(payloads.length,0)
 Original.permission='granted'
 assert.ok(send() instanceof Original)
 const registration=new win.ServiceWorkerRegistration()
 await registration.showNotification('群',{body:'作者: 通知'})
 await assert.rejects(registration.showNotification('fail',{body:'消息'}))
 assert.equal(payloads.length,2)
 assert.ok(!payloads.join('').includes('private'))
 assert.equal(actions,0)
})
test('invalidated reader disconnects observer, timer and event bridge without late sends',async()=>{
 const {reader}=await import('../lib/reader.mjs')
 const controller=new AbortController()
 let invalid=false,stopped=false,cancelled=false,timer,sends=0
 const ctx={signal:controller.signal,onInvalidated:f=>controller.signal.addEventListener('abort',f),
   get isInvalid(){if(invalid)controller.abort();return invalid}}
 const doc=Object.assign(new EventTarget(),{querySelector:()=>null,documentElement:{}})
 const globals={document:doc,window:new EventTarget(),MutationObserver:class{observe(){}disconnect(){stopped=true}},
   setInterval:fn=>{timer=fn;return 11},clearInterval:id=>{cancelled=id===11}}
 const prior=Object.fromEntries(Object.keys(globals).map(k=>[k,globalThis[k]]))
 try{
   Object.assign(globalThis,globals)
   const invoke=reader(()=>{sends++},{},ctx)
   invalid=true;timer();await Promise.resolve()
   assert.ok(stopped&&cancelled)
   assert.equal(await invoke({op:'state'}),null)
   window.dispatchEvent(new Event('offline'))
   assert.equal(sends,0)
 }finally{Object.assign(globalThis,prior)}
})
test('only accepted messages suppress native UI, no simulated clicks or closes',async()=>{
 const win=new EventTarget(),b=monitor(),shown=[]
 win.Notification=class{
   static permission='granted'
   constructor(title,{body}){this.title=title;this.body=body;shown.push(title)}
 }
 win.ServiceWorkerRegistration=class {async showNotification(title){shown.push(title)}}
 win.addEventListener('workthread:quiet',e=>e.preventDefault())
 win.addEventListener('workthread:notice',e=>{
   const m=parseNotice(e.detail,prefs,[])
   if(m&&b.canSilence(b.ingest(m,prefs)))e.preventDefault()
 })
 observePage(win);observePage(win)
 for(let i=0;i<30;i++){
   const n=new win.Notification('甲',{body:'消息'+i})
   n.addEventListener('click',()=>assert.fail())
   n.addEventListener('close',()=>assert.fail())
   n.close()
 }
 await new win.ServiceWorkerRegistration().showNotification('其他',{body:'小林: @小夏 还好吗？'})
 assert.equal(b.snapshot().list.length,31)
 assert.deepEqual(shown,[])
 new win.Notification('未知',{body:'验证码123456'})
 new win.Notification('其他',{body:'普通人: 群普通消息'})
 assert.deepEqual(shown,['未知','其他'])
})
test('persistent recovery skips old notifications, retains repeated messages, never closes',async()=>{
 const {persistent}=await import('../lib/persistent.mjs')
 const start=Date.now()
 const n={timestamp:start,title:'甲',body:'收到',close:()=>assert.fail()}
 const sw={getRegistration:async()=>({getNotifications:async()=>[n,n,{...n,timestamp:start-1}]})}
 const read=persistent(start),received=[]
 await read(sw,x=>received.push(x));await read(sw,x=>received.push(x))
 assert.equal(received.length,2)
})
test('reattach confined to same document and complete non-discarded tabs',async()=>{
 const {reattach}=await import('../lib/reattach.mjs')
 const calls=[]
 await reattach({runtime:{getManifest:()=>({content_scripts:[{matches:['https://*.feishu.cn/next/messenger*'],js:['reader']},{world:'MAIN',js:['main']}]})},tabs:{query:async()=>[{id:1,status:'complete'},{id:2,discarded:true,status:'complete'},{id:3,status:'loading'}]},scripting:{executeScript:async args=>{calls.push(args);return [{documentId:'doc',result:{valid:true}}]}}})
 assert.deepEqual(calls.map(c=>c.target.tabId),[1,1,1])
 assert.deepEqual(calls.slice(1).map(c=>c.target.documentIds),[['doc'],['doc']])
})
