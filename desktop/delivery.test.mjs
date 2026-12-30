import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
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
test('同名服务去重，历史快照缺少 Case 或人员 ID 时保留留样条件',()=>{
  const view=deliveryView({...x,apps:['cart-api','tax-worker'],tasks:[{name:'联调',owners:['小周'],done:true}]},pack)
  assert.equal(view.services.length,3)
  assert.match(view.next,/留样/)
  const legacy=deliveryView({...x,tasks:[{name:'确认历史留样',owners:['小周'],done:true}]},pack)
  assert.match(legacy.next,/留样/)
})
const sample={name:'确认历史留样 case2',owners:['小周'],ownerIds:['qa-1'],done:true}
const sampleGate=caseId=>({label:'确认 QA 留样（Case '+caseId+'）',role:'QA',caseId,line:5})
function remaining(tasks,gates=[sampleGate('2')],qaOwnerIds=['qa-1']){
  return deliveryView({...x,tasks,qaOwnerIds},{inventory:{gates}}).gates.map(g=>g.label)
}
test('唯一完成回执只解除精确 Case，身份以 QA ID 交集为准',()=>{
  const other=sampleGate('20')
  assert.deepEqual(remaining([{...sample,owners:['改名'],ownerIds:['dev','qa-1']}],
    [sampleGate('2'),other],['qa-2','qa-1']),[other.label])
  for(const task of [{...sample,done:false},{...sample,ownerIds:['qa-2']},{...sample,ownerIds:undefined},
    ...['留样','留样 Case 20','Case 02 留样','留样 ShowCase 2','留样 Case 2a','留样 Case 2.1',
        'Case 2、3 留样','Case 2 和 Case 20 留样','联调 Case 2'].map(name=>({...sample,name}))])
    assert.equal(remaining([task]).length,1,task.name)
  assert.equal(remaining([sample],[sampleGate('2')],null).length,1)
  assert.equal(remaining([{...sample,ownerIds:['']}],[sampleGate('2')],['']).length,1)
  assert.equal(remaining([sample],inv.gates).length,1)
  const numbered={role:'QA',label:'Case 2 留样',line:5}
  assert.deepEqual(remaining([sample],[numbered]),[])
  assert.equal(remaining([sample],[{...numbered,caseId:null}]).length,1)
  const partial={...x,tasks:[sample],qaOwnerIds:sample.ownerIds,workflowIncomplete:true}
  assert.equal(deliveryView(partial,{inventory:{gates:[numbered]}}).gates.length,1)
  assert.equal(remaining([sample,sample]).length,1)
  assert.equal(remaining([sample],[sampleGate('2'),sampleGate('2')]).length,2)
})
const ui=readFileSync(new URL('./delivery-ui.js',import.meta.url),'utf8')
test('已编号用例完成后，无编号留样仍需核实并进入简报',()=>{
  const item={...x,qaOwnerIds:['qa-1'],tasks:[{...sample,name:'Case 8 留样'}]}
  const gates=[{...sampleGate('8'),line:2},{...inv.gates[0],line:4,caseId:null}]
  const pack={inventory:{gates}}
  const d=deliveryView(item,pack)
  assert.deepEqual(d.gates.map(g=>g.line),[4])
  assert.equal(d.next,gates[1].label)
  const lines=runInNewContext(ui+'\nhandoffDelivery(item)',{item,deliveryView,packets:new Map([[item.id,{pack}]])})
  assert.equal(lines[0],'待核对 · '+gates[1].label)
})
test('交付和交接先列回滚与失败，再列日期冲突、待确认和方案',()=>{
  const item={...x,actual:'2026-05-02'}
  const services=[...inv.services,{name:'bad-test',check:{state:'pipeline',environment:'test',result:'failed'}},{name:'bad-prod'}]
  const facts=[['shop-ui','pending'],['bad-prod','failed'],['cart-api','rolled_back']].map(([component,state])=>
    ({environment:'production',component,state,at:'2026-05-02T08:00:00Z'}))
  const evidence={inventory:{...inv,services},release:{facts}}
  const d=deliveryView(item,evidence)
  assert.match(d.next,/已回滚/)
  assert.deepEqual(d.gates.slice(0,3).map(g=>g.hard),[true,true,true])
  assert.match(d.gates[3].label,/日期/)
  assert.deepEqual(d.services.map(s=>s.name),['cart-api','bad-prod','bad-test','shop-ui'])
  const lines=runInNewContext(ui+'\nhandoffDelivery(item)',{item,deliveryView,packets:new Map([[item.id,{pack:evidence}]])})
  assert.match(lines[0],/回滚.*生产部署失败.*测试流水线失败/)
  assert.match(lines[1],/日期.*未完成.*留样/)
  assert.match(lines[2],/^cart-api · 生产记录已回滚 · 测试流水线成功/)
  const recovery={...facts[2],state:'success',at:'2026-05-03T08:00:00Z'}
  const recovered=deliveryView(item,{...evidence,release:{facts:[...facts,recovery]}})
  assert.match(recovered.next,/bad-prod.*失败/)
  assert.equal(recovered.completed,1)
  assert.ok(!recovered.gates.some(g=>g.label.includes('回滚')))
})
test('非当前需求回执也刷新确认页，未安装刷新函数时可用',()=>{
  const scope={selected:x,dialog:{querySelector:()=>null},item:{id:'other'},packets:new Map(),deliveryView}
  const update=runInNewContext(ui+'\nupdateDelivery',scope)
  update(scope.item)
  let calls=0
  scope.refreshIssues=()=>calls++
  scope.packets.set(scope.item.id,{pack})
  update(scope.item)
  assert.equal(calls,1)
})
test('无方案时保留用户待办，不捏造顺序和部署结果',()=>{
  const d=deliveryView(x)
  assert.deepEqual(d.steps,[])
  assert.equal(d.next,x.tasks[0].name)
  assert.equal(d.services.length,0)
})
