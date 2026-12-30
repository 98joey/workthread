// Untrusted, display-only hints. Never infer a persistent chat ID from a title alone.
export function parseNotice(raw,p,cards){
  if(typeof raw!=='string'||raw.length>4000)return
  let data
  try{data=JSON.parse(raw)}catch{return}
  if(typeof data?.title!=='string'||typeof data.body!=='string')return
  const name=data.title.trim(),body=data.body.trim()
  if(!name||name.length>100||!body||body.length>1500||/^(飞书|Lark|Feishu)$/i.test(name))return
  const parts=/^([^:：\n]{1,40})[:：]\s*([\s\S]+)$/.exec(body)
  const known=[...new Map([...p.groups.map(g=>({...g,group:true})),...cards]
    .filter(c=>c.name===name).map(c=>[c.id,c])).values()]
  if(known.length>1)return
  const chat=known[0]
  const followed=p.groups.some(g=>g.id===chat?.id)
  const group=!!(chat?.group||followed||parts)
  const sender=parts?.[1].trim()||''
  const text=parts?.[2].trim()||body
  if(!text||/^(我|Me)$/i.test(sender))return
  return {name,sender,text,group,id:chat?.id||'notice:'+name,notification:true,
    truncated:/…$|\.\.\.$/.test(text),unsupported:/^\[(图片|文件|视频|链接|语音)\]/.test(text)}
}
