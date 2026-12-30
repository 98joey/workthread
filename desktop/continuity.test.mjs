import {test} from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {execFileSync} from 'node:child_process'
import {monitor,defaults} from '../extension/lib/monitor.mjs'
import {desktop} from '../extension/lib/desktop.mjs'

// Exercise the same script composition as the signed WebKit build.
const html=execFileSync('python3',['-B','-c','from build import build; print(build())'],
  {cwd:new URL('.',import.meta.url),encoding:'utf8'})
const script=html.split('<script>').at(-1).split('</script>')[0]
const base={mine:true,todo:true,stages:[],tasks:[],roles:[],current:[],status:'开发中'}
const a={...base,id:'1234567890',title:'商家结算币种改造',plan:'2030-01-03'}
const b={...base,id:'2345678901',title:'物流地址智能纠错',plan:'2030-02-28'}
const snapshot={account:'demo',updated:new Date().toISOString(),items:[a,b],sprint:'测试迭代',cycleId:'A',period:[]}
function launch(native=false){
  const elements={},out=[]
  const document={getElementById:id=>elements[id]??={
    innerHTML:'',textContent:'null',open:false,close(){this.open=false},showModal(){this.open=true},
    querySelector(s){return s==='.proofs'&&this.innerHTML.includes('class="proofs"')?{}:null},
    querySelectorAll(){return []}
  },activeElement:{id:''},addEventListener(){},querySelector(){return null}}
  const w={document,addEventListener(){},matchMedia(){return {matches:true}},setInterval(){},
    setTimeout(){},clearTimeout(){},scrollTo(){},localStorage:{setItem(){}},console}
  if(native)w.webkit={messageHandlers:{workthread:{postMessage:m=>out.push(m)}}}
  w.window=w
  vm.createContext(w)
  const js=s=>vm.runInContext(s,w)
  js(script)
  w.boot({...snapshot},{},true)
  return {w,js,out}
}

test('扩展投递 → 正在看依据的 A 不被 B 换走，移除 B 后追问不能回到 A',async()=>{
  const {w,js}=launch()
  const box=monitor(),p=defaults()
  const client=desktop(async q=>{w.incoming(q.rows,q.live);return {ok:true}})
  let row=0
  async function put(text){
    const name='同事'
    box.ingest({id:'dm',group:false,text,row:String(++row),name,sender:name},p)
    client.update('demo',box,'session')
    await new Promise(resolve=>setImmediate(resolve))
    assert.ok(client.connected)
  }
  await put('需求'+a.id+'哪天上线？')
  js("run('evidence')")
  await put('需求'+b.id+'哪天上线？')
  assert.equal(js('dialog.open'),true)
  assert.equal(js('binding(currentLetter()).item.id'),a.id)
  js("run('close');run('nav:回答');run('letter:0')")
  assert.equal(js('binding(currentLetter()).item.id'),b.id)
  js("run('dismiss')")
  await put('那什么时候上线？')
  js("run('letter:0')")
  assert.equal(js('binding(currentLetter()).item?.id'),undefined)
  assert.doesNotMatch(js('resultFor(currentLetter()).text'),/2030/)
})

test('回滚传入简报及确认，随后重发清除阻塞且保留手改文字',()=>{
  const {js}=launch()
  js("run('nav:交接');packets.set(selected.id,{pack:{release:{facts:[]}}})")
  function append(state,hour){
    const fact={component:'cart-api',environment:'production',state,at:'2030-01-01T0'+hour+':00:00Z'}
    js('packets.get(selected.id).pack.release.facts.push('+JSON.stringify(fact)+');updateDelivery(selected)')
  }
  append('success',1)
  js("run('rebrief')")
  assert.match(js('content()'),/生产记录成功/)
  append('rolled_back',2)
  assert.match(js("$('brief').value"),/已回滚/)
  assert.doesNotMatch(js('content()'),/生产记录成功/)
  assert.equal(js('issues.length'),1)
  js("run('nav:确认')")
  assert.match(js('content()'),/cart-api.*回滚/)
  js("record.brief='保留人工交接';run('nav:交接');$('brief').value=record.brief")
  append('success',3)
  assert.equal(js('issues.length'),0)
  assert.equal(js("$('brief').value"),'保留人工交接')
  assert.match(js("content()"),/手改/)
})

test('同名迭代切换后拒收旧请求回包，切换消息仅携带目标范围',()=>{
  const {w,js,out}=launch(true)
  const cycles=['A','B'].map(cycleId=>({account:snapshot.account,cycleId,sprint:snapshot.sprint}))
  w.boot({...snapshot,cycles},{},true)
  js("requestItem(selected);run('nav:迭代');run('cycle:1')")
  const old=out.find(m=>m.op==='research').request
  assert.deepEqual({...out.find(m=>m.op==='scope')},{op:'scope',account:'demo',cycleId:'B'})
  w.receive({...snapshot,cycleId:'B',cycles})
  w.contextResult(old,{inventory:{services:[{name:'stale'}]}})
  assert.equal(js('data.cycleId'),'B')
  assert.equal(js("deliveryFor(selected).services.some(s=>s.name==='stale')"),false)
})

test('满队列时只找回确实因容量挤出的手改稿，主动移除不留副本',async()=>{
  for(const dismiss of [true,false]){
    const {js,w}=launch()
    const box=monitor(),p=defaults()
    const add=i=>box.ingest({id:'dm',group:false,text:'测试 '+i,row:String(i),name:'同事',sender:'同事'},p)
    const client=desktop(async q=>{w.incoming(q.rows,q.live,q.evicted);return {ok:true}})
    add(1)
    client.update('demo',box,'s')
    await new Promise(resolve=>setImmediate(resolve))
    js("drafts.set(activeLetter,'手改稿')")
    if(dismiss)box.apply('dismiss','1')
    for(let i=2;i<=101;i++)add(i)
    client.update('demo',box,'s')
    await new Promise(resolve=>setImmediate(resolve))
    assert.ok(client.connected)
    assert.equal(js('letters.length'),100)
    assert.equal(js('retainedDrafts().length'),dismiss?0:1)
    assert.deepEqual(box.evicted(),dismiss?[]:['1'])
  }
})
