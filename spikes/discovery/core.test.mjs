import test from 'node:test'
import assert from 'node:assert/strict'
import {discover,messages,verify} from './core.mjs'

const parent={account:'demo',chat:'a',topic:'orders',id:'1',seq:1,rev:1,text:'R-218'}
const child={...parent,id:'2',seq:2,text:'开关开了吗',reply:'1'}
test('recompute after late parent, edit, withdraw and stale replay',()=>{
  const box=messages()
  box.accept(child)
  assert.equal(box.issue(child),null)
  box.accept(parent)
  assert.equal(box.issue(child),'R-218')
  box.accept({...parent,text:'R-193',rev:2})
  assert.equal(box.issue(child),'R-193')
  box.accept({...parent,removed:true,rev:3})
  assert.equal(box.accept(parent),'duplicate')
  assert.equal(box.issue(child),null)
})
for(const field of ['account','chat','topic'])test('isolate '+field,()=>{
  const box=messages(), other={...child,[field]:'other'}
  box.accept(parent)
  box.accept(other)
  assert.equal(box.issue(other),null)
})
test('ambiguous reference and cyclic reply fail closed',()=>{
  const box=messages()
  box.accept(parent)
  box.accept({...child,text:'R-218 或 R-193'})
  assert.equal(box.issue(child),null)
  box.accept({...parent,text:'?',reply:'2',rev:2})
  box.accept({...child,rev:2})
  assert.equal(box.issue(child),null)
})

const common={id:'api',refs:['R-218','R-193'],at:'20:00'}
const pages={
  mine:[[],['R-218']],
  'cycles/R-218':[['I-1']],
  'members/I-1':[['R-218'],['R-193','R-218']],
  'nodes/R-218':[[{stage:'提测'}],[{stage:'验收',owner:'我'}]],
  'nodes/R-193':[[{stage:'联调',owner:'同事'}]],
  'sheets/R-218':[['P72']],
  'sheets/R-193':[['P72']],
  'steps/P72':[[common,{id:'web',refs:['R-218']}],[common,{id:'extra',refs:[]}]]
}
function replay(data=pages){
  return discover((route,n)=>{
    const parts=data[route]
    if(parts?.[n-1]) return {rows:parts[n-1],more:n<parts.length}
  })
}
test('personal tasks expand to colleagues and paged nodes',()=>{
  const {iterations:[i],gaps}=replay()
  assert.deepEqual(gaps,[])
  assert.equal(i.requirements.length,2)
  assert.equal(i.requirements[1].nodes[0].owner,'同事')
  assert.equal(i.requirements[0].nodes[1].owner,'我')
})
test('shared, specific and unassigned release steps',()=>{
  const {iterations:[i]}=replay()
  assert.deepEqual(i.steps.map(s=>s.linked),[['R-218','R-193'],['R-218'],[]])
  assert.equal(i.steps[0].at,'20:00')
})
test('partial data signals gap',()=>{
  assert.deepEqual(replay({...pages,'members/I-1':[['R-218'],null]}).gaps,['members/I-1'])
})
test('conflicting versions of a step do not silently overwrite',()=>{
  const {iterations:[i],gaps}=replay({...pages,'steps/P72':[[common,{...common,at:'22:00'}]]})
  assert.equal(gaps.length,1)
  assert.ok(i.steps[0].conflict)
  assert.deepEqual(i.steps[0].linked,[])
})
const change={app:'orders',env:'prod',cluster:'blue',namespace:'flags',key:'export',target:true}
const task={key:'export',owner:'陈屿'},claim={key:'export',owner:'周可'}
const config={...change,draft:true,published:false}
test('reassignment does not activate a draft',()=>{
  assert.deepEqual(verify(change,task,claim,config),{owner:null,contested:true,publication:'draft',runtime:'unknown'})
  assert.deepEqual(verify(change,claim,claim,config),{owner:'周可',contested:false,publication:'draft',runtime:'unknown'})
  assert.equal(verify(change,claim,claim,{...config,published:true}).runtime,'unknown')
})
for(const k of ['app','env','cluster','namespace','key'])test('isolate config '+k,()=>{
  assert.equal(verify(change,task,null,{...config,[k]:'other'}).publication,'unknown')
})

import {membership} from './core.mjs'
const target={project_key:'demo',work_item_type:'cycle'}
function check(values,ids,total=ids.length) {
  return membership({target,field:{value:values?.map(id=>({id}))??null},
    relation:{list:ids.map(id=>({id,project_key:'demo',work_item_type_key:'cycle'})),pagination:{total}}})
}
test('multiple cycles are retained regardless of field order',()=>{
  assert.deepEqual(check(['2','1'],[1,2]),{state:'multiple',ids:['1','2']})
})
test('empty relation, inaccessible field and disagreement are distinct',()=>{
  assert.equal(check(null,[]).state,'unlinked')
  assert.equal(membership({target}).state,'unknown')
  assert.equal(check([1],[2]).state,'conflict')
  assert.equal(check([1],[1],2).state,'unknown')
})
test('do not silently round unsafe integer IDs',()=>{
  assert.equal(check([2**54],[2**54]).state,'unknown')
})
