async () => {
  // Only visible release metadata. Do not copy page text, code diffs or account information.
  const path=location.pathname
  const match=path.match(/^\/app\/(\d+)\/(overview|sprint\/\d+)\/?$/)
  if(!match||location.protocol!=='https:')return null
  const ready=()=>match[2]==='overview'?
    document.querySelector('a[href$=".git"]')&&document.querySelector('tr a[href*="/sprint/"]'):
    document.querySelector('.pipeline-info-item')&&document.querySelector('.stage-info-main .n-tag__content')&&document.body.innerText.includes('分支名')
  if(!ready())await new Promise(resolve=>{
    const observer=new MutationObserver(()=>{if(ready())finish()})
    const timer=setTimeout(finish,6500)
    function finish(){clearTimeout(timer);observer.disconnect();resolve()}
    observer.observe(document.body,{childList:true,subtree:true,characterData:true})
  })
  const result={app:match[1],path}
  if(match[2]==='overview'){
    const repos=[...document.links].filter(a=>a.pathname.endsWith('.git'))
    if(repos.length!==1)return null
    result.repository=repos[0].hostname+repos[0].pathname.slice(0,-4)
    result.changes=[]
    for(const row of document.querySelectorAll('tr')){
      const link=row.querySelector('a[href*="/sprint/"]')
      if(!link||link.origin!==location.origin||!link.pathname.startsWith('/app/'+result.app+'/sprint/'))continue
      const branch=row.cells[1]?.innerText.trim()
      if(branch&&branch.length<=100)result.changes.push({branch,path:link.pathname})
      if(result.changes.length>=60)break
    }
  }else{
    const items=[...document.querySelectorAll('.pipeline-info-item')].filter(x=>x.innerText.includes('流水线版本'))
    if(items.length!==1)return null
    const versions=items[0].innerText.match(/\b\d+\.\d+\.\d+\.[a-f0-9]{8,40}\b/g)
    if(versions?.length!==1)return null
    result.version=versions[0]
    result.branches=[...new Set([...document.links].filter(a=>a.pathname.includes('/tree/'))
      .map(a=>a.innerText.trim()).filter(s=>/^[\w./-]{1,100}$/.test(s)))].slice(0,12)
    result.stages=[...document.querySelectorAll('.stage-info-main .n-tag__content')].flatMap(tag=>{
      const [label,state,...rest]=tag.parentElement.parentElement.innerText.trim().split('\n').map(t=>t.trim())
      if(rest.length||!/^(确认部署到|部署到|预发|生产|测试|代码构建|线上验证|负责人审批|合并|开发)/.test(label)||
         !/^(待确认|待审批|已通过|进行中|已完成|已成功|成功|失败|待执行|已中止)$/.test(state))return []
      return [{label:label.slice(0,36),state}]
    })
  }
  return result
}
