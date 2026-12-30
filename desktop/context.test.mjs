import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {answerFor,intentFor,resolveThread,artifactLink} from './context.mjs'
import {suggestionFor} from './association.mjs'
import {desktop} from '../extension/lib/desktop.mjs'
import {monitor,defaults} from '../extension/lib/monitor.mjs'

const x={id:'1234567890',title:'商城多币种结算',status:'开发中',plan:'2030-05-10',tasks:[{name:'前端联调',owners:['我'],done:false}],stages:[]}
const y={...x,id:'9876543210',title:'仓库商品盘点'}
const data={items:[x,y],sprint:'春季交付',updated:new Date().toISOString()}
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

// Mirror build.py's shared script scope with an in-memory inbox and native bridge.
function evidenceHarness(rows,items=[x,y]){
  const messages=[]
  const source=['association.mjs','delivery.mjs','context.mjs','evidence.js'].map(name=>
    readFileSync(new URL(name,import.meta.url),'utf8').replace(/^import .*$/gm,'').replaceAll('export function','function')
  ).join('\n')
  const api=runInNewContext(source+'\n({packets,contextBinding,requestEvidence,researchInbox,copyContext,resultFor,receive:window.contextResult})',{
    window:{},data:{...data,items},items,choices:new Map(),threadRows:()=>rows,currentLetter:()=>rows[0],
    binding:m=>api.contextBinding(m),native:{postMessage:msg=>messages.push(msg)},setTimeout:()=>0,clearTimeout(){},
    page:'回答',dialog:{open:false},document:{activeElement:{}},$:()=>null,render(){},updateDelivery(){}
  })
  return {...api,messages}
}
test('未查证的交付线索中断继承和后续追问，预查只使用本人待办 ID',()=>{
  const items=[x,y,{...y,id:'1111111111'}].map(i=>({...i,mine:true,todo:true}))
  for(const cue of ['feat/another-topic','fix/abc','cart !35','MR !35','MR #12345','10.12.30.1234abcd']){
    const current={...b,text:'那 '+cue+' 上线了吗？'}
    const later={...b,id:'3',stamp:4000}
    assert.ok(!bind(current,[a]).item,cue)
    assert.ok(!bind(later,[current,a]).item,cue)
    const api=evidenceHarness([current,a],items)
    api.requestEvidence(current)
    assert.deepEqual(api.messages.map(m=>[m.op,m.item]),[['research',x.id],['research',y.id]])
    assert.ok(!JSON.stringify(api.messages).includes(cue))
  }
  const known={...b,text:'那 '+linked.branch+' 呢？'}
  const api=evidenceHarness([known,{...a,text:'需求'+y.id}])
  api.packets.set(x.id,{pack:packet})
  assert.equal(api.contextBinding(known).item,x)
})
test('分支里的标题、混合线索中的单条命中都不能绕过预查',()=>{
  const item={...x,title:'Money Format',mine:true,todo:true}
  for(const text of ['那 feat/money-format-new 呢？','那 shop!9 和 cart!35 呢？']){
    const m={...b,text}
    const api=evidenceHarness([m,a],[item,{...y,mine:true,todo:true}])
    api.packets.set(x.id,{pack:packet,at:Date.now()})
    assert.equal(api.contextBinding(m).item,undefined)
    api.requestEvidence(m)
    assert.deepEqual(api.messages.map(r=>r.item),[y.id])
  }
  assert.equal(fromArtifact('shop!9 和 '+stage.version).item,x)
  assert.equal(bind({...b,text:'那 CI/CD 怎么样？'},[a]).item,x)
})
test('两个预查回包顺序不影响归属，等齐后只按新需求排序和拟稿',()=>{
  const items=[x,y].map(i=>({...i,mine:true,todo:true}))
  const m={...b,text:'那 '+linked.branch+' 上线了吗？'}
  for(const newFirst of [true,false]){
    const api=evidenceHarness([m,a],items)
    api.requestEvidence(m)
    const [old,current]=api.messages
    const received=msg=>api.receive(msg.request,msg===current?{...packet,docs:{facts:[{ref:'PRD',text:'新需求条款'}]}}:
      {docs,release:{status:'ok',facts:[{...release,component:'old-service'}]}})
    received(newFirst?current:old)
    assert.equal(api.contextBinding(m).item,undefined)
    assert.ok(!api.messages.some(r=>r.query===m.text))
    received(newFirst?old:current)
    assert.equal(api.contextBinding(m).item,items[1])
    assert.doesNotMatch(api.resultFor(m).text,/old-service|部署成功/)
    const ranks=api.messages.filter(r=>r.op==='rank'&&r.query===m.text)
    assert.equal(ranks.length,1)
    assert.equal(ranks[0].texts[0],'新需求条款')
  }
})
test('同会话边界无正文也截断追问，跨会话不截断，边界本身不触发查证',()=>{
  const edge={thread:a.thread,stamp:2000,boundary:true}
  assert.ok(!bind(b,[edge,a]).item)
  assert.ok(!bind(b,[a,{...edge,stamp:a.stamp}]).item)
  assert.equal(bind(b,[{...edge,thread:'other'},a]).item,x)
  const api=evidenceHarness([b,edge,a])
  assert.ok(!api.contextBinding(b).item)
  api.researchInbox()
  assert.deepEqual(api.messages.map(m=>m.item),[x.id])
})
test('Agent 在合法范围内推荐低相关条款也不能替换本地首选或绕过置信度',()=>{
  const facts=[{ref:'PRD',text:'企业订单支持批量付款'},{ref:'PRD',text:'个人订单支持单笔付款'}]
  const reply=(text,scores)=>answerFor({...a,text},{item:x},data,{docs:{status:'ok',facts}},scores,{intent:'spec',passage:1})
  const r=reply('企业订单支持什么？',[.93,.66])
  assert.match(r.text,/企业订单/)
  assert.doesNotMatch(r.text,/个人订单/)
  assert.deepEqual(r.evidence.find(e=>e.key==='docs').lines.filter(l=>l.used).map(l=>l.text),[facts[0].text])
  assert.doesNotMatch(reply('有哪些限制？',[.64,.66]).text,/个人订单/)
})
test('同步失败或快照过旧时，普通任务、QA、流程、日期和兜底草稿均待核实',()=>{
  const item={...x,roles:[['QA',['甲方']]],tasks:[{name:'发布',owners:['乙方'],done:false}],stages:[['UAT','not_started']]}
  const pack={docs,inventory:{gates:[{role:'QA',label:'核实留样'}]}}
  const reply=(text,snapshot)=>answerFor({...a,text},{item},snapshot,pack).text
  assert.match(reply('谁负责发布？',data),/乙方/)
  assert.match(reply('找谁留样？',data),/甲方/)
  for(const snapshot of [{...data,syncFailed:true},{...data,updated:new Date(Date.now()-1800000).toISOString()}]){
    for(const text of ['谁负责发布？','找谁留样？','进展怎么样？','什么时候上线？','开关生效了吗','下单支持多币种吗？']){
      const draft=reply(text,snapshot)
      assert.doesNotMatch(draft,/甲方|乙方|开发中|2030|UAT 还没开始/)
      assert.match(draft,/同步失败|过期/)
    }
    assert.match(reply('下单支持多币种吗？',snapshot),/多币种结算/)
    assert.doesNotMatch(suggestionFor(a,item,snapshot),/开发中|2030/)
  }
})
test('多组件先报生产失败和回滚，测试失败不被成功计数掩盖',()=>{
  const events=['A','B','C','D','E'].map((component,i)=>({...release,component,state:i===3?'rolled_back':i===4?'failed':'success'}))
  for(const text of ['上线了吗','进度怎么样','还差什么']){
    const draft=answer(text,...events).text
    assert.match(draft,/D[^。]*已回滚/)
    assert.match(draft,/E[^。]*部署失败/)
    assert.doesNotMatch(draft.split('已回滚')[0],/成功|开发中/)
  }
  const services=['success','failed'].map((result,i)=>({name:'svc'+i,check:{state:'pipeline',environment:'test',result}}))
  for(const text of ['能提测吗','进度怎么样','卡在哪']){
    const draft=answerFor({...a,text},{item:x},data,{inventory:{services}}).text
    assert.match(draft,/svc1.*测试流水线失败/)
    assert.doesNotMatch(draft.split('失败')[0],/成功/)
  }
  const mixed=answerFor({...a,text:'进度怎么样'},{item:x},data,{
    inventory:{services},release:{status:'ok',facts:[...events].reverse()}
  }).text
  assert.match(mixed,/已回滚.*部署失败.*测试流水线失败.*部署成功/)
  const retry={...events[3],at:'2024-02-09T09:00:00Z',state:'success'}
  assert.doesNotMatch(answer('发布了吗',events[3],retry).text,/回滚/)
})
test('复制给 Agent 用匿名编号串联组件、时间和状态，无原文、人员、仓库或制品定位信息',()=>{
  const item={...x,status:'secret-status',tasks:[{name:'secret-task',owners:['secret-owner'],done:false}]}
  const m={...a,text:'需求'+x.id+' secret-question 上线了吗？'}
  const api=evidenceHarness([m],[item])
  const rollback={...release,component:'secret-A',state:'rolled_back',text:'secret · text',ref:'secret-ref'}
  const retry={...rollback,state:'success',at:'2024-02-09T09:00:00Z'}
  const other={...retry,component:'secret-B'}
  function copy(facts){
    api.packets.set(x.id,{pack:{
      docs:{facts:[{ref:'PRD',text:'secret-doc'}]},
      git:{facts:[{...linked,repo:'secret-A',text:'secret-commit'}]},
      inventory:{services:[{name:'secret-B',check:stage},{name:'secret-C',check:{
        environment:'test',state:'pipeline',result:'failed',checked:retry.at,version:'secret-build'
      }}]},
      release:{status:'ok',facts,checks:[{...stage,repo:'secret-B',checked:retry.at}]}
    }})
    api.copyContext(m)
    const {op,text}=api.messages.at(-1)
    assert.equal(op,'copy')
    assert.doesNotMatch(text,/secret|1234567890|money-format|aabbccdd|shop/)
    return JSON.parse(text).evidence.find(e=>e.source==='release').lines
  }
  const first=copy([rollback,retry,other])
  assert.ok(first[0].component)
  assert.equal(first[0].component,first[1].component)
  assert.notEqual(first[0].component,first[2].component)
  assert.equal(first[2].component,first[3].component)
  assert.equal(first[0].state,'rolled_back')
  assert.equal(first[1].state,'success')
  assert.equal(first[3].state,'confirmation')
  assert.equal(first[3].environment,'test')
  assert.equal(first.length,5)
  assert.equal(first[4].result,'failed')
  assert.equal(new Set(first.map(r=>r.component)).size,3)
  assert.equal(Date.parse(first[0].at),Date.parse(rollback.at))
  assert.equal(Date.parse(first[1].at),Date.parse(retry.at))
  assert.equal(copy([other,rollback])[0].component,first[2].component)
  const unknown=copy([{...other,component:'secret-C',environment:'secret-env',state:'secret-state'}])[0]
  assert.equal(unknown.component,first[4].component)
  assert.equal(unknown.state,'unknown')
  assert.equal(unknown.environment,'unknown')
})
