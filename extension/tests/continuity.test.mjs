import test from 'node:test'
import assert from 'node:assert/strict'
import {monitor,defaults} from '../lib/monitor.mjs'
import {parseNotice} from '../lib/notices.mjs'
import {envelope} from '../lib/desktop.mjs'

const p=defaults()
const card=n=>({id:'chat',name:'示例',group:false,sender:'',text:'问题'+n,unread:n})
const row=n=>({...card(n),row:String(n),sender:'示例'})
const notice=n=>parseNotice(JSON.stringify({title:'示例',body:card(n).text}),p,[card(n)])

test('initial unread and a matching live notice stay separate in either order',()=>{
  for(const first of [true,false]){
    const b=monitor()
    if(first)b.feed([card(1)],p)
    const id=b.ingest(notice(1),p)
    if(!first)b.feed([card(1)],p)
    const [live,history]=b.snapshot().list
    assert.equal(b.status().count,1)
    assert.equal(live.id,id)
    assert.ok(b.canSilence(id))
    assert.equal(b.canSilence(history.id),false)
    assert.deepEqual(envelope(b,'test').map(x=>[x.origin,x.replay]),[['通知',false],['摘要',true]])
    b.feed([{...card(1),unread:2}],p)
    assert.equal(b.snapshot().list.length,2)
    assert.equal(b.snapshot().list[0].notification,false)
  }
})

test('a recovered historical body cannot absorb a new notification',()=>{
  const b=monitor()
  b.feed([card(2)],p)
  b.recover('chat',[row(1),row(2)],p)
  const id=b.ingest(notice(1),p)
  assert.ok(b.canSilence(id))
  assert.equal(b.status().count,1)
  assert.equal(b.snapshot().list.length,3)
})

test('return with a newer body recovers the follow-up once and keeps the preview draft',()=>{
  const b=monitor()
  b.feed([card(0)],p)
  b.remember('chat','0')
  b.feed([card(1)],p)
  b.apply('generate','1')
  b.apply('edit','1','手改')
  const rows=[0,1,2].map(row)
  b.returnTo('chat',rows,p)
  b.recover('chat',rows,p)
  assert.equal(b.needsRecovery('chat'),false)
  b.remember('chat','2')
  b.recover('chat',rows,p)
  b.ingest(row(2),p)
  b.ingest(row(3),p)
  const s=b.snapshot()
  assert.deepEqual(s.list.map(x=>x.row),['3','2','1'])
  assert.equal(s.list[2].draft,'手改')
  assert.equal(s.recovered,1)
  assert.deepEqual(b.status(),{missed:false,count:3})
})

test('a live notice and the follow-up after an initial unread share one ID',()=>{
  const b=monitor()
  b.feed([card(1)],p)
  const id=b.ingest(notice(2),p)
  b.recover('chat',[row(0),row(1),row(2)],p)
  assert.deepEqual(b.snapshot().list.map(x=>[x.row,x.replay]),[['2',false],['1',true]])
  assert.equal(b.snapshot().list[0].id,id)
  assert.equal(b.status().count,1)
})

test('ambiguous, missing or incomplete anchors flag a gap and allow a valid retry',()=>{
  for(const rows of [[row(2)],[row(1),{...row(1),row:'other'},row(2)],
    [row(1),undefined],[row(1),{...row(2),id:'other'}]]){
    const b=monitor()
    b.feed([card(1)],p)
    b.recover('chat',rows,p)
    assert.equal(b.snapshot().list.length,1)
    assert.ok(b.needsRecovery('chat'))
    assert.ok(b.status().missed)
    b.recover('chat',[row(1),row(2)],p)
    assert.deepEqual(b.status(),{missed:false,count:1})
  }
})

test('only the observed unread increase pairs with notifications during backfill',()=>{
  for(const early of [true,false]){
    const b=monitor()
    b.feed([card(2)],p)
    b.feed([card(4)],p)
    if(early)b.ingest(notice(3),p)
    const rows=[1,2,3,4,5].map(row)
    b.recover('chat',rows,p)
    if(!early)b.ingest(notice(3),p)
    for(const m of rows)b.ingest(m,p)
    assert.deepEqual(b.snapshot().list.map(x=>[x.row,x.replay]),
      [['5',false],['4',false],['3',false],['2',true],['1',true]])
    assert.equal(b.status().count,3)
    assert.equal(b.snapshot().recovered,3)
  }
})

test('reader retries a partial render without applying a self reply twice',async()=>{
  const {reader}=await import('../lib/reader.mjs')
  let tick,ready,active=false,unread=0
  const started=new Promise(resolve=>{ready=resolve})
  const visible={getClientRects:()=>[{}]}
  const main={querySelector:q=>q==='._2b17aec6'?{innerText:'示例'}:
    q==='._5e10f104'?{innerText:'问题',querySelector:()=>null}:null}
  const feed={...visible,closest:()=>({dataset:{feedId:'chat'}}),
    get dataset(){return {feedActive:String(active)}},
    querySelector:q=>q==='.a11y_feed_card_main'?main:
      q==='.avatarWithBadge sup'&&unread?{...visible,innerText:String(unread)}:null}
  const rows=['历史']
  const bubble=(text,i)=>({...visible,dataset:{id:String(i)},querySelector:q=>
    q==='.message-content'?{innerText:text,querySelector:()=>null}:
    q==='.message-self'?text==='本人回复':q==='.message-is-p2p'||q==='.message-not-self'})
  const doc=Object.assign(new EventTarget(),{title:'',documentElement:{},
    querySelector:q=>q.endsWith('img')?{src:'https://example.invalid/avatar'}:
      q==='.chatWindow_chatName'&&active?{innerText:'示例'}:null,
    querySelectorAll:q=>q==='.a11y_feed_card_item'?[feed]:active?rows.map(bubble):[]})
  const globals={document:doc,window:new EventTarget(),location:{origin:'https://example.invalid'},
    MutationObserver:class{observe(){}},setInterval:fn=>{tick=fn;return 1}}
  const saved=Object.getOwnPropertyDescriptors(globalThis)
  try{
    Object.assign(globalThis,globals)
    const cmd=reader(s=>{if(s.watching)ready()},{get:async k=>({[k]:p})})
    const scan=async()=>{tick();await Promise.resolve();return cmd({op:'state'})}
    await started
    unread=1
    await scan()
    active=true
    assert.ok((await scan()).missed)
    rows.push('问题','本人回复','追问')
    const state=await scan()
    assert.equal(state.missed,false)
    assert.deepEqual(state.list.map(x=>[x.text,!!x.stale]),[['追问',false],['问题',true]])
    rows.push('再问')
    assert.equal((await scan()).count,2)
    assert.equal(unread,1)
  }finally{
    for(const k of Object.keys(globals)){
      if(saved[k])Object.defineProperty(globalThis,k,saved[k])
      else delete globalThis[k]
    }
  }
})
