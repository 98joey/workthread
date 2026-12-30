// Build a loopback-only test page with simulated Chromium messaging and the actual bundles.
import {readFileSync,writeFileSync,mkdirSync,cpSync,mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
const dir=mkdtempSync(tmpdir()+'/workthread-')
cpSync('.output/chrome-mv3',dir,{recursive:true})
const html=readFileSync(dir+'/sidepanel.html','utf8')
mkdirSync(dir+'/next/messenger',{recursive:true})
writeFileSync(dir+'/next/messenger/index.html',html.replace('<body>',`<body>
<meta http-equiv="Content-Security-Policy" content="img-src 'none'">
<div class="navHeader_avatarContainer"><div class="ud__avatar"><img src="https://example.invalid/fiction"></div></div>
<div id="feeds"></div><button id="incoming">模拟来信</button>
<script>
let handler
window.Notification=class {
 static permission='granted'
 constructor(title,opts){this.title=title;this.body=opts.body}
}
window.ServiceWorkerRegistration=class {showNotification(){return Promise.resolve()}}
window.errors=[]
window.addEventListener('error',e=>errors.push(e.message))
window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)))
function card(id,name,author,text,count){
 let node=document.getElementById('feed'+id)
 if(!node){node=document.createElement('div');node.id='feed'+id;document.querySelector('#feeds').append(node)}
 node.dataset.feedId=id
 node.innerHTML='<div class="a11y_feed_card_item"><div class="avatarWithBadge">'+(count?'<sup>'+Number(count)+'</sup>':'')+'</div><div class="a11y_feed_card_main"><div class="_2b17aec6">'+name+'</div><div class="_5e10f104"><span>'+(author?'<span>'+author+':</span>':'')+'<span>'+text+'</span></span></div></div></div>'
}
function run(on){
 card(1,'模拟甲','','能上线吗？',on)
 card(2,'模拟乙','','配置好了？',on)
 card(3,'甲群','小何','通知',on)
 card(4,'乙群','小林','普通消息',on)
 card(5,'丙群','小林','@小夏 今天能上线吗？',on)
 card(6,'丁群','小何','@小夏 帮忙看一下',on)
}
run(false)
document.querySelector('#incoming').onclick=()=>run(true)
const local={get:async k=>({[k]:JSON.parse(localStorage.getItem(k))}),set:async obj=>Object.entries(obj).forEach(([k,v])=>localStorage.setItem(k,JSON.stringify(v))),remove:async k=>localStorage.removeItem(k)}
const runtime={id:'test',onMessage:{addListener(fn){handler=fn}},getURL:s=>s,sendMessage:()=>{if(!runtime.id)throw Error('Extension context invalidated.');return Promise.resolve(true)}}
window.chrome=window.chrome||{}
Object.assign(window.chrome,{runtime,storage:{local},tabs:{query:async()=>[{id:1}],onActivated:{addListener(){}},sendMessage:(id,m)=>new Promise(done=>handler(m,{id:'test',url:'sidepanel.html'},done))}})
</script><script src="/content-scripts/notices.js"></script><script src="/content-scripts/feishu.js"></script>`))
createServer((req,res)=>{
 const file=req.url==='/'?'/next/messenger/index.html':req.url
 if(!/^\/(next\/messenger\/index.html|(assets|chunks|content-scripts)\/[\w.-]+)$/.test(file)){res.writeHead(404);res.end();return}
 try{const data=readFileSync(dir+file);res.setHeader('Content-Type',file.endsWith('html')?'text/html':file.endsWith('js')?'text/javascript':'text/css');res.end(data)}
 catch{res.writeHead(404);res.end()}
}).listen(18273,'127.0.0.1')
