import {inbox,judge,candidates,safe} from '../lib/inbox.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
const msg=(id,text='上线了吗？',direction='in')=>({id,text,direction})
const start=()=>{const b=inbox();b.scan([msg('0')],true);return b}
test('baseline, history prepend, self and redraw stay quiet',()=>{
 const b=start(),rows=[msg('old'),msg('0'),msg('self','上线了吗？','self')]
 b.scan(rows);b.scan(rows)
 assert.equal(b.snapshot().count,0)
 assert.ok(b.replay(rows));assert.equal(b.snapshot().list.length,1)
 assert.equal(b.snapshot().count,0)
})
test('duplicate redraw vs same content, independent drafts',()=>{
 const b=start(),rows=[msg('0'),msg('1'),msg('2')]
 b.scan(rows);b.scan(rows);b.generate('1');b.edit('1','编辑中')
 b.scan([...rows,msg('3')])
 assert.equal(b.snapshot().count,3)
 assert.equal(b.snapshot().list[2].draft,'编辑中')
 b.dismiss('1');b.scan(rows)
 assert.ok(!b.snapshot().list.some(m=>m.id==='1'))
})
test('analysis precedes on-demand candidates',()=>{
 const b=start()
 b.scan([msg('0'),msg('1','生产出故障了，能马上回滚吗？')])
 const item=()=>b.snapshot().list[0]
 assert.equal(item().priority,'优先看');assert.equal(item().draft,undefined)
 b.generate('1')
 assert.equal(item().options.length,3)
 assert.equal(item().options[0].name,'先核实')
})
test('sensitive and unsupported content never enters reply queue',()=>{
 for(const s of ['请发验证码？','token?','https://example.org/','12345678','a'.repeat(510)])assert.equal(safe(s),false)
 const b=start();b.scan([msg('0'),msg('1','密码是多少？'),msg('2','上线了吗？','unknown')])
 assert.equal(b.snapshot().list.length,0)
})
test('explicit delivery gap needs manual resume',()=>{
 const b=start();b.scan([msg('1')]);assert.ok(b.snapshot().gap)
 b.resume([msg('1')]);b.scan([msg('1'),msg('2')]);assert.equal(b.snapshot().count,1)
})
test('modified or missing text invalidates suggestions without discarding edited draft',()=>{
 const b=start();b.scan([msg('0'),msg('1')]);b.generate('1');b.edit('1','旧稿')
 b.scan([msg('0'),msg('1','撤回')])
 assert.equal(b.snapshot().count,0);assert.equal(b.snapshot().list[0].draft,'旧稿')
})
test('context and urgency hints are local and tentative',()=>{
 assert.equal(judge('那现在呢？','开关需要关注').label,'核对配置')
 assert.equal(judge('不急，今天能测吗？').priority,'不急')
 assert.equal(candidates({...judge('进度如何？'),text:'进度如何？'}).length,3)
})
test('no response requested and sensitive replies stay out',()=>{
 const b=start()
 b.scan([msg('0'),msg('1','麻烦了，已解决，无需回复')])
 assert.equal(b.snapshot().count,0)
})
test('a retracted context invalidates the follow-up',()=>{
 const b=start()
 b.scan([msg('0'),msg('1','刚提了开关配置'),msg('2','那现在呢？')])
 assert.equal(b.snapshot().list[0].context,'刚提了开关配置')
 b.scan([msg('0'),msg('1','撤回'),msg('2','那现在呢？')])
 assert.ok(b.snapshot().list[0].stale);assert.equal(b.snapshot().list[0].context,'')
})
test('loss of visibility invalidates pending answers without losing edits',()=>{
 const b=start(),r=[msg('0'),msg('1')]
 b.scan(r);b.generate('1');b.edit('1','手写')
 b.interrupt('暂停');b.resume(r)
 assert.equal(b.snapshot().list[0].draft,'手写')
 assert.ok(b.snapshot().list[0].stale)
})
