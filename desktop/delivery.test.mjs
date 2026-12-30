import test from 'node:test'
import assert from 'node:assert/strict'
import {deliveryView} from './delivery.mjs'
import {answerFor} from './context.mjs'

const x={id:'123456',title:'商城购物车多币种结算',status:'研发中',tasks:[{owners:['我'],name:'调整表单配置',done:false}],stages:[],roles:[['QA',['小周']]]}
const inv={services:[{name:'shop-ui',check:{platform:'FX',state:'confirmation',environment:'test'}},
 {name:'cart-api',check:{platform:'Ark',state:'pipeline',environment:'test',result:'success'}}],
 steps:[{label:'准备数据'},{label:'部署服务'}],gates:[{label:'确认 QA 历史留样',role:'QA',line:6}],
 configs:[{label:'商城工单'},{label:'aPaaS 页面'}],
 expected:{forms:5,pages:1,fields:8,hidden:1,baseline:12},observed:{forms:4,formFields:7,pageVersion:14,pageFields:7}}
const pack={inventory:inv,release:{facts:[],status:'missing'},git:{facts:[]},docs:{facts:[]}}
const reply=text=>answerFor({origin:'正文',text},{item:x},{sprint:'冬季'},pack).text

test('同一证据供交接和回答使用，测试状态不证明生产生效',()=>{
  const d=deliveryView(x,pack)
  assert.equal(d.success,1)
  assert.equal(d.completed,0)
  assert.equal(d.gates[0].owner,'小周')
  assert.match(reply('发布顺序是什么？'),/准备数据 → 部署服务/)
  assert.match(reply('哪些服务？'),/shop-ui、cart-api/)
  assert.match(reply('找谁留样？'),/小周/)
  assert.match(reply('能提测了吗？'),/还不能确认可以提测/)
  assert.doesNotMatch(reply('能提测了吗？'),/生产/)
  assert.doesNotMatch(reply('进度怎么样了？'),/已经上线|已经生效/)
})
test('表单汇总和展示引用分开，明确排除隐藏字段，缺读时不报零',()=>{
  const d=deliveryView(x,pack)
  assert.match(d.configs[0].result,/4\/5.*7\/8/)
  assert.match(d.configs[1].result,/v14.*v12.*7\/7/)
  assert.equal(deliveryView(x,{inventory:{...inv,observed:{}}}).configs[0].result,'')
  assert.match(reply('需要做哪些配置？'),/商城工单.*aPaaS/)
})
test('生产回滚高于计划，时间相同有冲突时不计入成功覆盖',()=>{
  const event={environment:'production',component:'cart-api',state:'success',at:'2026-05-01T08:00:00Z'}
  const d=deliveryView(x,{...pack,release:{facts:[event,{...event,at:'2026-05-02T08:00:00Z',state:'rolled_back'}]}})
  assert.match(d.next,/已回滚/)
  assert.equal(d.gates[0].hard,true)
  assert.equal(d.completed,0)
  assert.equal(deliveryView(x,{...pack,release:{facts:[event,{...event,state:'failed'}]}}).completed,0)
})
test('同名服务去重，普通任务完成不能解除留样条件',()=>{
  const view=deliveryView({...x,apps:['cart-api','tax-worker'],tasks:[{name:'联调',owners:['小周'],done:true}]},pack)
  assert.equal(view.services.length,3)
  assert.match(view.next,/留样/)
  const ready=deliveryView({...x,tasks:[{name:'确认历史留样',owners:['小周'],done:true}]},pack)
  assert.doesNotMatch(ready.next,/留样/)
})
test('无方案时保留用户待办，不捏造顺序和部署结果',()=>{
  const d=deliveryView(x)
  assert.deepEqual(d.steps,[])
  assert.equal(d.next,x.tasks[0].name)
  assert.equal(d.services.length,0)
})
