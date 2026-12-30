import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {execFileSync} from 'node:child_process'
import {monitor,defaults} from '../extension/lib/monitor.mjs'
import {envelope} from '../extension/lib/desktop.mjs'

const html=execFileSync('python3',['-B','-c','from build import build; print(build())'],
  {cwd:new URL('.',import.meta.url),encoding:'utf8'})
const script=html.split('<script>').at(-1).split('</script>')[0]
const a={id:'1234567890',title:'订单<甲>',status:'开发中',plan:'2030-01-08',tasks:[],roles:[],stages:[],current:[]}
const b={...a,id:'2234567890',title:'仓库&乙',plan:'2030-02-09'}
const snapshot={account:'demo',cycleId:'one',updated:new Date().toISOString(),sprint:'模拟迭代',items:[a,b]}
const first={id:'s/1',thread:'dm',kind:'dm',name:'模拟会话',sender:'测试',stamp:1000,origin:'正文',text:'需求'+a.id+'进展？'}
const second={...first,id:'s/2',stamp:2000,text:'需求'+b.id+'进展？'}
const follow={...first,id:'s/3',stamp:3000,text:'那什么时候上线？'}

function launch(){
  const events={},out=[],nodes={}
  const document={activeElement:{id:''},addEventListener(k,f){events[k]=f},querySelector(){return null},
    getElementById(id){return nodes[id]??={id,textContent:'null',innerHTML:'',open:false,
      showModal(){this.open=true},close(){this.open=false},
      querySelector(s){return [...this.innerHTML.matchAll(/class="([^"]+)"/g)].some(m=>m[1].split(' ').includes(s.slice(1)))?{}:null}}}}
  const w={document,addEventListener(){},scrollTo(){},matchMedia:()=>({matches:true}),
    setTimeout(){},clearTimeout(){},setInterval(){},
    webkit:{messageHandlers:{workthread:{postMessage:m=>out.push(structuredClone(m))}}}}
  w.window=w
  vm.createContext(w)
  const js=code=>vm.runInContext(code,w)
  js(script)
  w.boot({...snapshot},{},true)
  return {w,js,out,dialog:nodes.modal,view:nodes.view,edit:value=>events.input({target:{id:'mailDraft',value}})}
}

test('移除只留下无正文边界，跨帧仍截断追问，清空后释放',()=>{
  const {w,js,edit}=launch()
  w.incoming([second,first],true)
  edit('个人手稿')
  w.run('dismiss')
  assert.equal(js('attentionCount()'),1)
  assert.equal(js('drafts.size'),0)
  assert.deepEqual({...js('threadRows().find(x=>x.boundary)')},{id:'s/2',thread:'dm',stamp:2000,boundary:true})
  for(const rows of [[follow,second,first],[follow,first]]){
    w.incoming(rows,true)
    assert.equal(js('currentLetter().id'),follow.id)
    assert.equal(js('binding(currentLetter()).item'),undefined)
    assert.doesNotMatch(js('answerCard()'),/2030-01-08|个人手稿|2234567890/)
  }
  w.incoming([],true)
  assert.equal(js('threadRows().length'),0)
})

test('同毫秒的边界优先于旧需求，新明确编号仍能开启后续追问',()=>{
  const {w,js}=launch()
  const simultaneous={...second,stamp:first.stamp}
  w.incoming([simultaneous,first],true)
  w.run('dismiss')
  w.incoming([follow,simultaneous,first],true)
  assert.equal(js('binding(currentLetter()).item'),undefined)
  w.incoming([follow,{...second,id:'s/4'},simultaneous,first],true)
  assert.equal(js('binding(currentLetter()).item.id'),b.id)
})

test('查证期间新信只更新数量，引用的前文撤回则关闭旧依据',()=>{
  const {w,js,dialog}=launch()
  w.incoming([follow,first],true)
  w.run('evidence')
  assert.ok(dialog.open)
  const proof=dialog.innerHTML
  dialog.scrollTop=72
  w.incoming([{...second,thread:'other',stamp:4000},follow,first],true)
  assert.equal(js('activeLetter'),follow.id)
  assert.ok(dialog.open)
  assert.equal(dialog.innerHTML,proof)
  assert.equal(dialog.scrollTop,72)
  assert.equal(js('attentionCount()'),3)
  w.incoming([follow,{...first,blocked:true,text:''}],true)
  assert.equal(dialog.open,false)
  assert.equal(dialog.innerHTML,'')
  assert.equal(js('binding(currentLetter()).item'),undefined)
})

test('仅现在页跨需求时提示两份依据，不改变当前工作或来信关联',()=>{
  const {w,js,view}=launch()
  w.incoming([first],true)
  assert.doesNotMatch(view.innerHTML,/mailMismatch/)
  w.incoming([second,first],true)
  assert.match(view.innerHTML,/mailMismatch.*不同需求.*订单&lt;甲&gt;.*仓库&amp;乙/)
  assert.equal(js('selected.id'),a.id)
  assert.equal(js('binding(currentLetter()).item.id'),b.id)
  w.run('nav:回答')
  assert.doesNotMatch(view.innerHTML,/mailMismatch/)
})

function overflowing(){
  const ui=launch(),box=monitor(),prefs=defaults()
  const add=i=>box.ingest({name:'模拟会话',id:'dm',row:String(i),text:i===1?'原私信样例':'测试消息'},prefs)
  const rows=()=>envelope(box,'s',()=>'dm')
  for(let i=1;i<=100;i++)add(i)
  ui.w.incoming(rows(),true)
  ui.w.run('nav:回答')
  ui.w.run('letter:99')
  ui.edit('手改稿<&>')
  add(101)
  ui.w.incoming(rows(),true)
  return {...ui,rows:rows()}
}

test('第 101 条同级消息挤出手改稿后仍可找回，仅保留编辑内容，可单独清除',()=>{
  const {w,js,view,dialog,out,rows}=overflowing()
  assert.equal(js('letters.length'),100)
  assert.equal(js('drafts.get("s/1")'),'手改稿<&>')
  assert.match(view.innerHTML,/找回手改稿/)
  assert.doesNotMatch(js('JSON.stringify(threadRows())'),/原私信样例|手改稿/)
  js('persist()')
  const saves=out.filter(m=>m.op==='save')
  assert.equal(saves.length,1)
  assert.doesNotMatch(JSON.stringify(saves),/原私信样例|手改稿/)
  w.run('recoverMail')
  assert.ok(dialog.open)
  assert.match(dialog.innerHTML,/手改稿&lt;&amp;&gt;/)
  assert.doesNotMatch(dialog.innerHTML,/原私信样例/)
  w.incoming(rows.slice(1),true)
  assert.ok(dialog.open)
  assert.equal(js('drafts.size'),1)
  w.run('forgetMail:s/1')
  assert.equal(js('drafts.size'),0)
  assert.doesNotMatch(view.innerHTML+dialog.innerHTML,/找回手改稿|手改稿&lt;/)
})

test('普通移除或撤回不进入找回列表，撤回时清掉正在编辑的草稿',()=>{
  for(const rows of [[first],[{...second,blocked:true,text:''},first]]){
    const {w,js,view,edit}=launch()
    w.incoming([second,first],true)
    w.document.activeElement={id:'mailDraft'}
    edit('已失效的草稿')
    w.incoming(rows,true)
    assert.equal(js('drafts.size'),0)
    assert.doesNotMatch(view.innerHTML,/找回手改稿|已失效的草稿/)
  }
})

test('阻断、暂停、清空、监听会话或账号切换清除暂存稿和弹窗',()=>{
  for(const reset of [
    (w,rows)=>w.incoming([{...first,blocked:true,text:''},...rows.slice(1)],true),
    w=>w.incoming([],false),w=>w.incoming([],true),
    (w,rows)=>w.incoming(rows.map(m=>({...m,id:'other/'+m.id.split('/')[1]})),true),
    w=>w.boot({...snapshot,account:'other'},{},true)
  ]){
    const {w,js,dialog,rows}=overflowing()
    w.run('recoverMail')
    reset(w,rows)
    assert.equal(js('drafts.size'),0)
    assert.equal(dialog.open,false)
    assert.equal(dialog.innerHTML,'')
  }
})

test('启动新账号或同账号另一迭代时，旧确认按钮及迟到的替换操作均失效',()=>{
  for(const scope of [{account:'other'},{cycleId:'two'}]){
    const {w,js,dialog,out}=launch()
    js("record.draft='原稿'")
    w.run('generate')
    assert.ok(dialog.open)
    w.boot({...snapshot,...scope},{records:{[a.id]:{draft:'新稿'}}},true)
    assert.equal(dialog.open,false)
    assert.equal(dialog.innerHTML,'')
    w.run('overwrite:draft')
    assert.equal(js('record.draft'),'新稿')
    assert.equal(out.filter(m=>m.op==='save').length,0)
    w.run('generate')
    w.run('overwrite:draft')
    assert.ok(!js('record.draft'))
    assert.equal(out.filter(m=>m.op==='save').length,1)
    w.receive(null)
    assert.equal(js('data.syncFailed'),true)
  }
})
