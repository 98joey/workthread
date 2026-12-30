import test from 'node:test'
import assert from 'node:assert/strict'
import {monitor,defaults} from '../lib/monitor.mjs'
import {protection} from '../lib/protection.mjs'
import {mute,unmute,validSite} from '../lib/quiet.mjs'
const p=defaults()
const msg=(n,extra={})=>({id:'chat',name:'Demo',group:false,sender:'',unread:n,text:'文本'+n,...extra})
const row=n=>msg(n,{row:String(n),sender:'Demo'})
test('sequential previews including repeated text and time label rerenders',()=>{
 const box=monitor()
 for(let i=0;i<61;i++){
   box.feed([msg(i,{text:'相同'})],p)
   box.feed([msg(i,{text:'相同',time:'昨天'})],p)
 }
 assert.equal(box.snapshot().count,60)
 assert.equal(box.snapshot().missed,false)
})
test('backfill four missing rows, merge tail, preserve draft and deduplicate',()=>{
 const b=monitor()
 b.feed([msg(0)],p);b.feed([msg(5)],p)
 b.apply('generate','1');b.apply('edit','1','草稿')
 const rows=[0,1,2,3,4,5].map(row)
 b.recover('chat',rows,p);b.recover('chat',rows,p)
 for(const m of rows.slice(1))b.ingest(m,p)
 const s=b.snapshot()
 assert.equal(s.missed,false);assert.equal(s.recovered,4);assert.equal(s.list.length,5)
 assert.equal(s.list[0].draft,'草稿')
 assert.deepEqual(s.list.map(x=>x.row),['5','4','3','2','1'])
})
test('ambiguous, partial or self-authored windows cannot import old history',()=>{
 for(const rows of [[row(1),row(2)],[row(3),row(2),row(3)],[row(2),row(3)],[row(1),{...row(2),self:true},row(3)]]){
  const b=monitor();b.feed([msg(3)],p);b.recover('chat',rows,p)
  assert.equal(b.snapshot().list.length,1)
 }
})
test('off-list return requires previous row anchor and honors mentions only',()=>{
 const b=monitor()
 b.remember('chat','1')
 const group=[1,2,3].map(i=>({...row(i),group:true,text:i===3?'@我 上线吗？':'通知'}))
 b.returnTo('chat',group.slice(1),p)
 assert.equal(b.snapshot().list.length,0)
 b.returnTo('chat',group,p);b.returnTo('chat',group,p)
 assert.deepEqual(b.snapshot().list.map(x=>x.kind),['mention'])
})
function storage(){
 const data={}
 return {get:async k=>({[k]:data[k]}),set:async o=>Object.assign(data,o),remove:async k=>delete data[k]}
}
test('protection survives worker restart and respects existing tab preferences',async()=>{
 const store=storage(),tab={autoDiscardable:true}
 const tabs={get:async()=>tab,update:async(id,changes)=>Object.assign(tab,changes)}
 const apply=protection(tabs,store)
 await apply(1,true);assert.equal(tab.autoDiscardable,false)
 await protection(tabs,store)(1,false);assert.equal(tab.autoDiscardable,true)
 tab.autoDiscardable=false
 await apply(2,true);await apply(2,false)
 assert.equal(tab.autoDiscardable,false)
 tab.autoDiscardable=true
 await Promise.all([apply(3,true),apply(3,false)])
 assert.equal(tab.autoDiscardable,true)
})
test('quiet applies only to exact Feishu origin and permission denial makes no changes',async()=>{
 const site='https://demo.feishu.cn'
 for(const invalid of ['https://demo.feishu.cn.example.org','http://demo.feishu.cn','https://demo.feishu.cn/abc'])assert.equal(validSite(invalid),false)
 let rule,allowed=false
 const api={storage:{local:storage()},permissions:{request:async()=>allowed,contains:async()=>allowed,remove:async()=>{allowed=false}},
 contentSettings:{notifications:{set:async r=>{rule=r},get:async()=>rule,clear:async()=>{rule=null}}}}
 assert.equal(await mute(api,site),false);assert.equal(rule,undefined)
 allowed=true
 assert.equal(await mute(api,site),true)
 assert.deepEqual(rule,{primaryPattern:site+'/*',setting:'block',scope:'regular'})
 await unmute(api);assert.equal(rule,null);assert.equal(allowed,false)
})
test('one repaired gap does not hide other chat gaps or a freeze',()=>{
 const b=monitor()
 b.feed([msg(3),msg(2,{id:'other'})],p)
 b.recover('chat',[1,2,3].map(row),p)
 assert.ok(b.status().missed)
 b.gap()
 b.recover('other',[1,2].map(i=>({...row(i),id:'other'})),p)
 assert.ok(b.status().missed)
 b.clearGap()
 assert.equal(b.status().missed,false)
})
