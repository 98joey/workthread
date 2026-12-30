// No raw HTML, external calls or credentials. A suggestion is never a verified project fact.
const question = /[?？]|吗[呀呢啊。！!\s]*$|怎么|如何|能否|是否|什么|咋样|多久|什么时候|麻烦|帮忙|请看|帮我|看看|确认下|同步一下|帮看|看一下|阻塞|急需|紧急|尽快|现在呢|然后呢|辛苦|挂了|麻烦|能不能/
const sensitive = /https?:|www\.|@|\d{7}|密码|口令|验证码|密钥|token|secret|bearer\s|私钥|身份证|银行卡|[a-z0-9_-]{28}/i
export function safe(text) {
  return typeof text==='string' && !!text.trim() && text.length<=500 && !sensitive.test(text)
}
export function suggestion(text,previous='') {
  const follow=/^(那|这个|刚才|所以|现在呢|然后呢|还有呢|它)/.test(text)
  const context=follow && safe(previous) ? previous : ''
  const rules=[
    [/白屏|报错|异常|失败|打不开|故障/,'排查问题','缺少复现条件','方便发一下出问题的时间、页面和操作步骤吗？我先对照一下。'],
    [/开关|配置|生效/,'核对配置','缺少实际生效记录','我先确认一下配置是否已经发布、在哪个范围生效。你看的是哪个环境？'],
    [/提测|联测|回归|能测|测试/,'确认测试范围','尚未核对版本或回归结果','我先核对一下测试环境的版本。你是想确认现在能否开始测，还是想看回归结果？'],
    [/发布|上线|灰度|全量|发版/,'确认上线状态','缺少发布和放量依据','我先核对一下发布和放量记录，确认后再同步。'],
    [/进度|多久|什么时候|几点|排期/,'询问进度','尚未确认时间','我先确认一下剩余工作和依赖，再给你一个时间。'],
    [/帮忙|麻烦|请看|帮我|看看|帮看/,'请求协助','需要明确范围','你最希望我先看哪一部分？有截止时间的话也告诉我一下。']
  ]
  const pick=s=>rules.find(r=>r[0].test(s))
  const direct=pick(text)
  const inherited=!direct && context && pick(context)
  const [,label,why,draft]=direct||inherited||[null,'待澄清','上下文不足','方便再补充一下具体指哪件事吗？']
  return {label,why,draft,context:inherited?context:''}
}
export function inbox(){
  const items=new Map()
  const seen=new Set()
  let tail='', previous='', previousId='', gap='', skipped=0, answered=false
  function add(row,replay){
    if(items.has(row.id)||row.direction!=='in'||!safe(row.text))return
    if (!replay && (!question.test(row.text)||/不用回|无需回复|不用答复|不用看了|已解决|不用管了/.test(row.text))) return
    if(items.size>=20){gap='已达 20 条，请先核对原会话';return}
    const info=judge(row.text,replay?'':previous)
    const plain=!question.test(row.text)
    items.set(row.id,{id:row.id,text:row.text,replay,...info,
      ...(plain?{label:'未发现明确提问',why:'手动查看，可忽略'}:{}),
      contextId:info.context?previousId:'',edited:false,stale:''})
  }
  function scan(rows,baseline=false){
    if(!rows.length || rows.some(r=>!r.id) || new Set(rows.map(r=>r.id)).size!==rows.length) {gap='无法确认消息标识';return}
    const index=rows.findIndex(r=>r.id===tail)
    if(!baseline && index<0){gap='消息列表已跳转，请检查缺口';return}
    if(previous && !rows.some(r=>r.id===previousId && r.text===previous && r.direction==='in'))previous=''
    for(const item of items.values()){
      if(item.context&&!rows.some(r=>r.id===item.contextId&&r.text===item.context&&r.direction==='in')){
        item.stale='所引用的上文已变化，请重新核对'
        item.context=''
      }
      const current=rows.find(r=>r.id===item.id)
      if(!current || current.text!==item.text || current.direction!=='in'){
        item.stale='原文已变化或离开可见列表，请回飞书核对'
      }
    }
    if(!baseline && !gap) for(const row of rows.slice(index+1)){
      if(seen.has(row.id))continue
      if(row.direction==='self'){
        answered=true
        previous=''
        for(const item of items.values()) if(!item.replay&&!item.stale)item.stale='你有新的发言，请确认是否仍需回复'
        continue
      }
      if(row.direction!=='in'||!safe(row.text)){skipped++;previous='';continue}
      add(row,false)
      previous=row.text;previousId=row.id
      answered=false
    }
    if(baseline)previous=''
    for(const row of rows)seen.add(row.id)
    if(seen.size>4000)gap='本次观察已达上限，请重新开始'
    tail=rows.at(-1).id
  }
  return {
    scan,
    replay(rows){const row=[...rows].reverse().find(r=>r.direction==='in'&&safe(r.text));if(row)add(row,true);return row&&items.has(row.id)?row.id:null},
    generate(id){
      const m=items.get(id)
      if(!m||gap||m.stale||m.options)return
      m.options=candidates(m)
      m.draft=m.options[0].text
    },
    edit(id,value){const m=items.get(id);if(m&&typeof value==='string'){m.draft=value.slice(0,1500);m.edited=true}},
    dismiss(id){items.delete(id)},
    interrupt(reason){gap=reason},
    resume(rows){
      gap=''
      for (const item of items.values()) if(!item.replay&&!item.stale)item.stale='曾中断观察，请回原对话复核'
      scan(rows,true)
    },
    snapshot(){const list=[...items.values()].reverse().map(x=>({...x}))
      return {gap,skipped,answered,list,count:list.filter(m=>!m.stale&&!m.replay).length}}
  }
}

// Jev-style separation: classify first, draft on demand, prioritize a response strategy.
export function judge(text,previous=''){
  const {label,why,context}=suggestion(text,previous)
  const priority=/不急|不用急|不用着急|不用赶/.test(text)?'不急':
    /紧急|立刻|马上|卡住|阻塞|线上故障|尽快|急需/.test(text)?'优先看':
    /今天|明天|之前|截止|点前|下班前/.test(text)?'有时限':'常规'
  const risk=/生产|全量|事故|回滚|删库|付款|发版|承诺/.test(text)?'涉及高影响操作，先核对范围和授权':why
  return {label,why:risk,context,priority}
}

const replies={
  '排查问题':['是所有人都遇到了，还是只影响部分账号？','我先看报错发生的时间和最近的变更，原因还需要核实。'],
  '核对配置':['你指的是配置已经发布，还是客户端已经读到新值？','我先对照已发布值和实际生效范围，再给你结论。'],
  '确认测试范围':['这次需要验证哪个环境、哪几个场景？','我先核对当前版本和最近一次回归记录，再确认能不能测。'],
  '确认上线状态':['你关心的是部署完成，还是所有用户都能用了？','我需要核实具体版本、放量范围和验证结果，暂时不能确认全量。'],
  '询问进度':['你需要的是预计完成时间，还是当前进度？','我先确认还差哪几步、在等谁，再同步排期。'],
  '请求协助':['能发一下具体问题和期望结果吗？','我先确认一下这件事的范围和依赖，再看怎么配合。'],
  '待澄清':['你希望我确认的是哪一部分？','我还缺一点背景，方便补充一下预期结果吗？'],
  '未发现明确提问':['这条是同步信息，还是需要我跟进？','好的，我先了解一下背景。']
}
export function candidates(m){
  const [ask,check]=replies[m.label]||replies['待澄清']
  const short=m.label==='未发现明确提问'?'收到。':suggestion(m.text,m.context).draft
  const list=[{name:'直接回',text:short},{name:'先问清',text:ask},{name:'先核实',text:check}]
  const first=m.label==='待澄清'||m.context?1:m.why.includes('高影响')||m.priority==='优先看'?2:0
  return [list[first],...list.filter((_,i)=>i!==first)]
}
