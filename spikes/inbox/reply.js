// Optional local test view. Keep imported text out of the demo HTML templates.
function installReplies(){
  const items = new Map()
  const header = document.querySelector('header')
  const launcher = document.createElement('button')
  launcher.className='primary'
  header.prepend(launcher)
  const label=()=>{launcher.textContent='飞书实测 · '+items.size}
  function suggest(text){
    if(/报错|失败|异常|白屏/.test(text))return ['排查问题','方便补充一下发生时间和操作步骤吗？我先核对一下。']
    if(/上线|发布|进度|生效/.test(text))return ['核对进度','我先核对一下最新记录，确认后再同步。']
    if(/测试|回归|提测/.test(text))return ['核对测试范围','想确认的是可以开始测试，还是已经通过回归？']
    if(/[?？]|请问|怎么|能否|可以吗/.test(text))return ['可能需要回复','方便补充一下具体场景吗？']
    return ['未发现明确提问 · 可忽略','收到。']
  }
  function detail(key){
    const m=items.get(key)
    show(m.history?'历史来信 · 回放':'新出现的来信 · 请核对原会话',
      '<p id="original" dir="auto"></p><p class="meta" id="intent"></p><h3>建议回答</h3><textarea id="replyText" aria-label="实测回复" autocomplete="off" style="min-height:100px;width:100%"></textarea><p class="meta">本地规则生成 · 复制后由你决定是否发送</p><button class="link" id="forget">清除此条</button>',
      '复制草稿',()=>copy($('replyText')))
    $('original').textContent=m.text
    $('intent').textContent=m.intent
    $('replyText').value=m.draft
    $('replyText').oninput=e=>{m.draft=e.target.value}
    $('cancel').onclick=()=>{sheet.close();open()}
    $('forget').onclick=()=>{items.delete(key);label();sheet.close();sheet.replaceChildren()}
  }
  function open(){
    show('回答 · 飞书实测','<p class="meta">仅当前会话 · 历史回放不计入待答</p><div id="inboxRows"></div>','关闭',()=>sheet.close())
    const demo=document.createElement('button')
    demo.className='link'
    demo.textContent='查看模拟消息'
    demo.onclick=()=>{sheet.close();demoList()}
    $('inboxRows').before(demo)
    $('cancel').hidden=true
    for(const [id,m] of items){
      const b=document.createElement('button')
      b.className='mail'
      b.textContent=(m.history?'回放 · ':'待核对 · ')+m.intent
      b.onclick=()=>{sheet.close();detail(id)}
      $('inboxRows').append(b)
    }
  }
  launcher.onclick=open
  const demoList=listMail
  listMail=()=>{if(items.size)open();else demoList()}
  label()
  return function receiveTest(m){
    if(!m?.id || typeof m.text!=='string'||!m.text.trim()||m.text.length>500)return false
    const previous=items.get(m.id)
    if(previous){
      if(previous.text!==m.text){
        previous.text=m.text
        previous.intent='内容已变更 · 旧稿需重新核对'
      }
      return false
    }
    const [intent,draft]=suggest(m.text)
    items.set(m.id,{text:m.text,intent,draft,history:!!m.history})
    label()
    return true
  }
}
