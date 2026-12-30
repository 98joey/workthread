import test from 'node:test'
import assert from 'node:assert/strict'
import {route,monitor,defaults,names} from '../lib/monitor.mjs'
const prefs={...defaults(),groups:[{id:'g',name:'群'}],members:['甲'],aliases:['小夏']}
const card={id:'a',group:true,name:'样例',sender:'甲',text:'@小夏 今天上线吗？',unread:1}
test('scope and order',()=>{
 const b=monitor()
 const rows=[card,{...card,id:'b',sender:'乙'},{...card,id:'d',group:false,sender:'',text:'来信'},{...card,id:'g',text:'通知'},{...card,id:'x',text:'通知'}]
 b.feed(rows.map(x=>({...x,unread:0})),prefs)
 b.feed(rows,prefs);b.feed(rows,prefs)
 assert.deepEqual(b.snapshot().list.map(x=>x.kind),['priority','mention','dm','group'])
 assert.equal(b.snapshot().count,3)
})
test('marker cannot identify latest speaker',()=>{
 const b=monitor();b.feed([{...card,marker:true,text:'通知'}],prefs)
 const [item]=b.snapshot().list
 assert.equal(item.kind,'signal');assert.equal(item.sender,'')
 b.apply('generate',item.id);assert.equal(item.options,undefined)
})
test('mention boundaries and self',()=>{
 for(const text of ['@所有人','@小夏天','甲@小夏'])assert.equal(route({...card,text},prefs),null)
 assert.equal(route({...card,self:true},prefs),null)
 assert.equal(route({...card,atMe:true,text:'其他',sender:'甲乙'},prefs),'mention')
 assert.deepEqual(names('甲、乙，甲'),['甲','乙'])
})
test('gaps, drafts, clear',()=>{
 const b=monitor();b.feed([{...card,unread:5}],prefs)
 assert.equal(b.snapshot().missed,true)
 b.clearGap();assert.equal(b.snapshot().missed,false)
 b.apply('generate','1');b.apply('edit','1','保留');b.feed([{...card,unread:6}],prefs)
 assert.equal(b.snapshot().list.at(-1).draft,'保留')
 b.apply('clear');assert.equal(b.snapshot().list.length,0)
})
test('sensitive content never appears in snapshot',()=>{
 const b=monitor();b.ingest({...card,text:'@小夏 验证码123456'},prefs)
 assert.equal(JSON.stringify(b.snapshot()).includes('123456'),false)
})
test('stop clears inbox, preferences and disables subsequent polling',async()=>{
 const {reader}=await import('../lib/reader.mjs')
 const fake={querySelector:q=>q.endsWith('img')?{src:'https://example.invalid/fixture'}:null,querySelectorAll:()=>[],title:'',addEventListener(){}}
 const globals={document:fake,window:fake,location:{origin:'https://example.invalid'},MutationObserver:class{observe(){}},setInterval:()=>0}
 const originals=Object.fromEntries(Object.keys(globals).map(k=>[k,globalThis[k]]))
 Object.assign(globalThis,globals)
 try{
  const data={}
  const cmd=reader(()=>{},{get:async()=>data,set:async o=>Object.assign(data,o),remove:async k=>delete data[k]})
  let state
  for(let i=0;i<20&&!state?.scope;i++){await new Promise(r=>setTimeout(r,25));state=await cmd({op:'state'})}
  const enabled=await cmd({op:'start',expected:state.scope})
  assert.ok(enabled.session)
  const stopped=await cmd({op:'stop',session:enabled.session})
  assert.equal(stopped.settings,null);assert.equal(stopped.list,undefined);assert.deepEqual(data,{})
  await new Promise(r=>setTimeout(r,300))
  assert.equal((await cmd({op:'state'})).session,'')
 }finally{Object.assign(globalThis,originals)}
})
