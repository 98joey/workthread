import test from 'node:test'
import assert from 'node:assert/strict'
import {associate,suggestionFor} from './association.mjs'
import {monitor,defaults} from '../extension/lib/monitor.mjs'
import {envelope,desktop} from '../extension/lib/desktop.mjs'
import {deliver} from '../extension/lib/deliver.mjs'

const sprint='春季交付第三期'
const a={id:'1234567890',title:'ARC-购物车多币种结算改造',status:'开发中',mine:true,todo:true,
  stages:[['UAT','not_started']],tasks:[{owners:['我'],name:'补齐用例',done:false}],plan:'2030-05-06'}
const b={...a,title:'ARC-备货仓库查询',id:'2234567890',mine:false,todo:false}
const incoming={name:'ARC',kind:'group',text:'什么时候上线？'}
const match=(text,kind='group')=>associate({...incoming,text,kind},[a,b],sprint)
test('同群多项，仅本人有待办也不能当作已关联',()=>{
  const x=match(incoming.text)
  assert.equal(x.candidate,a)
  assert.equal(x.item,undefined)
  assert.equal(x.options.length,2)
  assert.doesNotMatch(suggestionFor(incoming,x.item),/2030|开发中/)
  assert.equal(match('什么时候上线','dm').candidate,undefined)
})
test('唯一标题、编号和群内特定片段，迭代与需求分开识别',()=>{
  assert.equal(match('需求'+b.id+'进展？','dm').item,b)
  assert.equal(match(a.title+'上线了吗','dm').item,a)
  assert.equal(match('多币种结算什么时候上线').item,a)
  assert.equal(match(sprint+'进展','dm').cycle,true)
  assert.equal(match('需求'+a.id+'和'+b.title).item,undefined)
  assert.equal(match('需求9999999999 '+a.title).item,undefined)
})
test('本人任务和计划可引用，不推断生产生效',()=>{
  const text=suggestionFor(incoming,a)
  for(const ref of ['开发中','补齐用例','UAT','计划','2030-05-06'])assert.ok(text.includes(ref))
  assert.match(suggestionFor(incoming,{...a,actual:a.plan}),/不一致/)
  assert.match(suggestionFor({...incoming,text:'开关生效了吗'},a),/需要核对/)
  assert.match(suggestionFor(incoming,{...a,plan:'2000-01-01'}),/日期已过/)
  assert.equal(suggestionFor({...incoming,blocked:true},a),'')
})
test('真实长度的需求号经扩展、过滤、关联到草稿，敏感内容与手写草稿不得透传',()=>{
  const box=monitor()
  const p=defaults()
  const add=text=>box.ingest({name:'示例',id:'test',text},p)
  const id=add('需求'+a.id+'什么时候上线？')
  box.apply('generate',id);box.apply('edit',id,'edited-only')
  for(const t of ['电话1234567890','需求12345678901','需求1234567890 密码','https://example.test'])add(t)
  const rows=envelope(box,'session')
  assert.equal(rows.filter(m=>m.blocked&&!m.text).length,4)
  assert.ok(!JSON.stringify(rows).includes('edited-only'))
  const m=rows.find(x=>!x.blocked)
  assert.equal(associate(m,[a,b],sprint).item,a)
  assert.match(suggestionFor(m,a),/开发中/)
})
test('范围不符不尝试网络连接，本机配对密钥不会经 hello 暴露',async()=>{
  const pair={id:'id',scope:'s',key:'local-only'}
  assert.equal((await deliver({scope:'other'},pair,'id')).ok,false)
  assert.equal((await deliver({scope:'s'},pair,'other')).ok,false)
  const hello=await deliver({type:'hello',scope:'s'},pair,'id')
  assert.ok(hello.ok&&!JSON.stringify(hello).includes(pair.key))
})
test('队列变化及时补发，重复帧不打扰，暂停清空',async()=>{
  const packets=[],box=monitor(),p=defaults()
  const client=desktop(async packet=>{packets.push(packet);return {ok:true}})
  client.update('s',box,'a')
  for(let i=0;i<40;i++){
    box.ingest({name:'示例',id:'test',text:'测试消息'},p)
    client.update('s',box,'a')
  }
  await new Promise(resolve=>setImmediate(resolve))
  client.update('s',box,'a')
  assert.deepEqual(packets.map(x=>x.rows.length),[0,40])
  assert.equal(client.connected,true)
  client.update('s',null,'')
  assert.equal(packets.at(-1).live,false)
  assert.equal(packets.at(-1).rows.length,0)
})
