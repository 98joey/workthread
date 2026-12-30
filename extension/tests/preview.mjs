import {readFileSync as read,writeFileSync} from 'node:fs'
const get=f=>read(f,'utf8')
const panel=get('entrypoints/sidepanel/index.html').split('<body>')[1].split('<script')[0]
const modules=['inbox','panel'].map(n=>get('lib/'+n+'.mjs').replaceAll('export function','function')).join('\n')
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>接续 · 回复实验</title>
<style>${get('entrypoints/sidepanel/style.css')}
body{min-height:100vh;display:grid;place-items:center;background:linear-gradient(125deg,#bddbf7,#f6eff7 58%,#fce5d9)}
.shell{width:min(910px,96vw);margin:4vh auto;overflow:hidden;border-radius:23px;background:var(--bg);display:grid;grid-template-columns:1.1fr 1fr;box-shadow:0 26px 80px #24324c30;border:1px solid #ffffff77}
aside{padding:28px;display:flex;flex-direction:column;background:var(--paper);min-height:650px;border-right:1px solid var(--line)}
aside h2{font-size:24px;margin:18px 0 3px}.face{display:inline-grid;place-items:center;color:white;background:#2479d8;width:34px;height:34px;border-radius:50%;margin-right:8px}
#stream{margin:18px 0;max-height:280px;overflow:auto;flex:1}.bubble{max-width:88%;width:fit-content;padding:11px 15px;border-radius:16px 16px 16px 4px;background:var(--bg);margin:9px 0;white-space:pre-wrap}
#presets{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto}#presets button{background:var(--tint);font-size:13px;padding:6px 10px}aside textarea{margin-top:14px;min-height:72px}
.right{min-width:0}#channel button{display:none}footer{margin-bottom:18px}
@media(max-width:700px){.shell{display:block;margin:10px auto}aside{min-height:0;padding:16px}#stream{max-height:120px}aside h2{margin:4px 0}aside textarea{min-height:50px}}
</style><body><div class="shell"><aside><small>WORKTHREAD　/　离线演示</small>
<h2><span class="face">林</span>林夏</h2><p class="meta">模拟对方来信，试试哪一种回应更合适。<br>只用虚构内容，页面不会发送任何消息。</p>
<div id="stream"></div><div id="presets"></div>
<textarea id="sample" aria-label="模拟消息" placeholder="也可以自己写一句提问…" maxlength="500"></textarea>
<button class="primary" id="sendTest">模拟来信</button><small id="hint"></small></aside>
<div class="right">${panel.replace('停止并清除','重置演示').replace('切换会话或刷新飞书后，原文与草稿会清除。','这里只使用示例消息，未连接飞书。')}</div></div>
<script>
${modules}
let box=inbox(),rows=[{id:'base',direction:'self'}]
box.scan(rows,true)
const by=id=>document.getElementById(id)
const ui=mount(async({op,id,value})=>{
 if(op==='stop'){location.reload();return {}}
 if(op==='generate')box.generate(id)
 if(op==='edit')box.edit(id,value)
 if(op==='dismiss')box.dismiss(id)
 return {...box.snapshot(),session:'demo',title:'林夏 · 演示',tab:1}
})
async function incoming(text){
 if(!safe(text)) {by('hint').textContent='请使用不含链接、联系方式或敏感信息的短句。';return}
 rows.push({id:String(rows.length),direction:'in',text})
 box.scan(rows)
 const p=document.createElement('div');p.className='bubble';p.textContent=text;by('stream').append(p);by('stream').scrollTop=by('stream').scrollHeight
 by('hint').textContent=box.snapshot().list[0]?.text===text?'请在「回答」里选择对应消息。':'没有发现明确提问，未加入待答。'
 await ui.refresh()
}
for(const [name,text] of [['开关','那这个开关现在生效了吗？'],['紧急','线上出现白屏，能马上帮忙排查吗？'],['提测','今天能开始回归测试吗？'],['无需回复','问题已解决，不用回复。']]){
 const b=document.createElement('button');b.textContent=name;b.onclick=()=>incoming(text);by('presets').append(b)
}
by('sendTest').onclick=()=>{incoming(by('sample').value.trim());by('sample').value=''}
incoming('今天能全量上线吗？业务在等通知。').then(()=>by('detail').querySelector('.primary')?.click())
</script></body></html>`
writeFileSync(process.argv[2],html)
