import test from 'node:test'
import assert from 'node:assert/strict'
import {answerFor,intentFor,resolveThread,artifactLink} from './context.mjs'
import {desktop} from '../extension/lib/desktop.mjs'
import {monitor,defaults} from '../extension/lib/monitor.mjs'

const x={id:'1234567890',title:'商城多币种结算',status:'开发中',plan:'2030-05-10',tasks:[{name:'前端联调',owners:['我'],done:false}],stages:[]}
const y={...x,id:'9876543210',title:'仓库商品盘点'}
const data={items:[x,y],sprint:'春季交付',updated:'2026-01-02T12:30:00Z'}
const a={id:'1',text:'需求1234567890可以上线了吗？',origin:'正文',thread:'a',name:'测试',sender:'甲',kind:'group',stamp:1000}
const b={...a,id:'2',text:'那现在呢？',stamp:3000}
const bind=(m,rows)=>resolveThread(m,[m,...rows],data.items,data.sprint)
const release={ref:'回执 12',component:'shop',state:'success',environment:'production',text:'部署成功',at:'2024-02-09T08:00:00Z'}
const docs={status:'ok',facts:[{ref:'PRD · 第 12 行',text:'订单列表展示退款金额。'},{ref:'BRD · 第 3 行',text:'下单时支持多币种结算。'}]}
const git={status:'ok',facts:[{ref:'store · aa12ef',text:'功能提交'}]}
const answer=(text,...facts)=>answerFor({...a,text},{item:x},data,{docs,git,release:{status:'ok',facts}})
test('同会话追问承接上文的需求和问题，当前明确编号优先',()=>{
  const link=bind(b,[a])
  assert.equal(link.item,x)
  assert.deepEqual(intentFor(b.text,link.turns),['release'])
  assert.equal(bind({...b,text:'那需求9876543210呢？'},[a]).item,y)
  assert.equal(bind({...b,text:'那需求9999999999呢？'},[a]).item,undefined)
  assert.equal(bind({...b,text:'那另外一项呢？'},[a]).item,undefined)
})
test('同名跨群、换人、过期、撤回、无 ID、历史和通知均不继承',()=>{
  for(const change of [{thread:'b'},{sender:'乙'},{stamp:310000},{replay:true},{thread:''},{origin:'通知'},{sample:true}])
    assert.ok(!bind({...b,...change},[a]).item)
  for(const change of [{blocked:true},{origin:'通知'},{text:'需求1234567890 和需求9876543210'},{text:'取消这个需求1234567890'}])
    assert.ok(!bind(b,[{...a,...change}]).item)
  assert.ok(!bind(b,[a,{...a,id:'interruption',sender:'乙',stamp:2000}]).item)
})
test('不泄露原始会话 ID，刷新后不共享上下文',async()=>{
  const box=monitor(),packets=[]
  const client=desktop(async v=>{packets.push(v);return {ok:true}})
  for(const id of ['sensitive-a','sensitive-b','sensitive-b'])box.ingest({id,name:'测试',text:'进展如何'},defaults())
  client.update('scope',box,'first')
  await new Promise(resolve=>setImmediate(resolve))
  client.update('scope',box,'second')
  const [one,two]=packets.map(x=>x.rows)
  assert.equal(one[0].thread,one[1].thread)
  assert.notEqual(one[0].thread,one[2].thread)
  assert.notEqual(one[0].thread,two[0].thread)
  assert.ok(!JSON.stringify(packets).includes('sensitive'))
})
test('五类证据在一起，测试环境、计划与代码提交不证明生产成功',()=>{
  const r=answer('已经上线了吗？',{...release,environment:'test'})
  assert.equal(r.count,5)
  assert.match(r.text,/生产部署还没有/)
  assert.doesNotMatch(r.text,/部署成功/)
  assert.match(answer('代码提交了吗？').text,/aa12ef/)
  assert.doesNotMatch(answer('开关开了吗',release).text,/开关已生效/)
  assert.match(answer('开关开了吗',release).text,/核对运行配置/)
})
test('只采信每个组件的最新生产事件，回滚、冲突和不同组件互不覆盖',()=>{
  const later={...release,state:'rolled_back',at:'2024-02-09T10:00:00Z'}
  const r=answer('上线了吗',release,later)
  assert.match(r.text,/已回滚/)
  assert.doesNotMatch(r.text,/部署成功/)
  assert.match(answer('发布了吗',release,{...release,state:'failed'}).text,/待核对/)
  assert.match(answer('上线了吗',release,{...later,component:'api'}).text,/部署成功/)
})
test('文档问题选择匹配条款，不把 Agent 产出的任意文字放入草稿',()=>{
  const r=answer('下单支持多币种吗？')
  assert.match(r.text,/BRD/)
  assert.doesNotMatch(r.text,/退款/)
  const result=answerFor({...a,text:'有啥约束？'},{item:x},data,{docs},[.45,.9],{intent:'spec',passage:1,text:'已全量上线'})
  assert.match(result.text,/多币种结算/)
  assert.doesNotMatch(result.text,/已全量上线/)
})
test('候选不能作为进度依据，阻断内容不拟稿',()=>{
  assert.doesNotMatch(answerFor(a,{candidate:x},data,{git}).text,/开发中/)
  assert.equal(answerFor({...b,blocked:true},{},data).text,'')
})

const linked={ref:'shop · 1234abcd',repo:'shop',branch:'feat/money-format',text:'变更路径一致',
  mr:{state:'merged',target:'sprint/20300515',iid:9,at:'2025-05-01T10:00:00Z'}}
const stage={repo:linked.repo,branch:linked.branch,platform:'FX',state:'confirmation',environment:'test',version:'10.12.30.aabbccdd'}
const packet={git:{status:'partial',facts:[linked]},release:{status:'unavailable',facts:[],checks:[stage]}}
const index=new Map([[x.id,{pack:packet}]])
const fromArtifact=(text,base={},p=index,changes={})=>artifactLink({...a,text,...changes},base,[x,y],p)
test('真实格式的分支、项目内 MR 和完整版本号可反查，拒绝子串和未限定的 MR 编号',()=>{
  for(const token of [linked.branch,'shop!9','shop !9',stage.version]){
    assert.equal(fromArtifact(token+'上线了吗').item,x)
    assert.ok(!fromArtifact('foo'+token).item)
    assert.ok(!fromArtifact(token+'-other').item)
    assert.ok(!fromArtifact(token,{},index,{blocked:true}).item)
    assert.ok(!fromArtifact(token,{},index,{origin:'通知'}).item)
  }
  for(const text of ['MR !9','sprint/20300515','!9','aabbccdd','other!9'])assert.ok(!fromArtifact(text).item)
})
test('同名分支、编号冲突及没有 MR 的分支不会自动写入草稿',()=>{
  const both=new Map([...index,[y.id,{pack:packet}]])
  assert.ok(!fromArtifact(linked.branch,{},both).item)
  assert.ok(!fromArtifact(linked.branch,{item:y,why:'需求编号一致'}).item)
  assert.ok(!fromArtifact(linked.branch,{why:'编号不在当前迭代范围内'}).item)
  const weak=new Map([[x.id,{pack:{git:{facts:[{...linked,mr:null}]}}}]])
  assert.equal(fromArtifact(linked.branch,{},weak).candidate,x)
})
test('MR 仅说明目标分支合入，测试待确认和制品命中都不证明上线或配置生效',()=>{
  const reply=(text,pack=packet)=>answerFor({...a,text},{item:x},data,pack)
  const result=reply('能上线了吗？')
  assert.match(result.deliveryLabel,/MR 已合入 · 测试部署待确认/)
  assert.match(result.text,/合入迭代分支.*FX.*测试部署待确认.*生产部署还没有/)
  assert.doesNotMatch(result.text,/主干|合入情况还|成功|20300515/)
  assert.ok(result.evidence.find(e=>e.key==='git').lines.some(l=>l.ref.includes('!9')))
  assert.ok(result.evidence.find(e=>e.key==='release').lines.some(l=>l.ref.includes(stage.version)))
  assert.match(reply('代码合并了吗').text,/合入迭代分支/)
  assert.match(reply('开关生效了吗').text,/还不能确认已生效/)
  const mismatch={...packet,release:{...packet.release,checks:[{...stage,repo:'another'}]}}
  assert.doesNotMatch(reply('上线了吗',mismatch).text,/测试部署待确认/)
  const open={...packet,git:{facts:[{...linked,mr:{...linked.mr,state:'opened'}}]}}
  assert.match(reply('MR 合并了吗',open).text,/待合入/)
  const rolled={...packet,release:{...packet.release,facts:[{...release,state:'rolled_back'}]}}
  assert.match(reply('发布了吗',rolled).text,/已回滚/)
})

test('无编号上文可以承接追问，撤回后清除，另一项尚在查询时等待',()=>{
  const first={...a,text:linked.branch+' 提测了吗？'}
  assert.equal(resolveThread(b,[first],data.items,data.sprint,new Map(),index).item,x)
  assert.ok(!resolveThread(b,[{...first,blocked:true}],data.items,data.sprint,new Map(),index).item)
  const waiting=new Map([...index,[y.id,{}]])
  const other={...y,mine:true,todo:true}
  assert.ok(!artifactLink(first,{},[x,other],waiting).item)
})
