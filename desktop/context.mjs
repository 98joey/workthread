import {deliveryView} from './delivery.mjs'
import {associate,snapshotWarning,suggestionFor} from './association.mjs'

// A thread is scoped to a single listener session, never to a person's display name.
const followUp=/^(那|这[个项次边]|刚才|之前|上面|所以|还有|现在|然后|它|啥时候|什么时候|谁[来负跟]|如何|有进展|好了|进度|能上|上线了吗|发了吗|有结果|到哪|怎么样)/
const changedTopic=/另外|另一个|换个|不(是|对)|刚才说错|重新|其他需求|别的|先不|取消|等等|改成|作废/
const reference=/(?:需求|工单|工作项|#)\s*[#：:]?\s*\d{5,}/
const artifactCue=/(?:\bMR\s*#?\s*\d+|!\d+|(?:feat|feature|fix|hotfix|bugfix)\/[\w./-]+|[a-z][\w-]*\/[\w./-]{6,}|\d+\.\d+\.\d+)/i
// Keep a branch slug or MR number out of title and requirement-ID matching.
function artifactParts(text){
  const tokens=new Set()
  const body=text.replace(/\bMR\s*[#!]?\s*(\d+)/gi,'!$1').replace(/([\w.-])\s+!(?=\d)/g,'$1!')
    .replace(/[\w./!-]+/g,token=>{
      if(!artifactCue.test(token))return token
      tokens.add(token)
      return ' '
    })
  return {body,tokens}
}
function messageLink(m,items,sprint){
  if(m&&!m.blocked&&artifactCue.test(m.text))return associate({...m,text:artifactParts(m.text).body},items,sprint)
  return associate(m,items,sprint)
}
export function resolveThread(m,rows,items,sprint,choices=new Map(),packets=new Map()){
  const base=messageLink(m,items,sprint)
  if(!m||m.blocked)return base
  const selected=items.find(i=>i.id===choices.get(m.id))
  if(selected)return {item:selected,why:'已为此条来信选择需求'}
  if(base.item||m.replay||m.sample||!m.thread||!m.stamp||m.origin==='通知'||reference.test(m.text)||artifactCue.test(m.text)||
    !followUp.test(m.text.trim())||changedTopic.test(m.text)||m.text.length>64||
    /多项|编号不在|仅命中/.test(base.why)||m.kind!=='dm'&&!m.sender)return base
  const prior=rows.filter(r=>r.thread===m.thread&&r.id!==m.id&&r.stamp<=m.stamp&&m.stamp-r.stamp<=300000)
    .sort((a,b)=>b.stamp-a.stamp||Number(!!b.boundary)-Number(!!a.boundary)).slice(0,4)
  const turns=[]
  for(const r of prior){
    if(r.boundary||r.stamp===m.stamp||r.blocked||r.replay||r.sample||r.origin==='通知'||r.sender!==m.sender||
      (r.kind==='dm')!==(m.kind==='dm')||changedTopic.test(r.text))break
    const ref=artifactLink(r,messageLink(r,items,sprint),items,packets)
    const anchor=items.find(i=>i.id===choices.get(r.id))||ref.item
    turns.unshift(r)
    if(anchor)return {item:anchor,why:'承接同一会话中上一条明确的需求',turns}
    if(!followUp.test(r.text.trim())||reference.test(r.text)||artifactCue.test(r.text)||/多项|仅命中/.test(ref.why))break
  }
  return base
}

// Messages can select an existing fact. Never use their contents to construct a query.
export function artifactLink(m,base,items,packets){
  if(m.blocked||m.sample||m.replay||m.origin==='通知'||!artifactCue.test(m.text)||
    /编号不在|多项/.test(base.why))return base
  const {tokens}=artifactParts(m.text)
  const hits=[]
  for(const item of items){
    const pack=packets.get(item.id)?.pack
    if(!pack)continue
    const checks=pack.release?.checks||[]
    const facts=pack.git?.facts||[]
    let matched=0,strong=false,why
    for(const token of tokens){
      const version=checks.some(c=>c.platform==='FX'&&c.version===token)
      const mr=facts.some(f=>f.mr&&f.repo+'!'+f.mr.iid===token)
      const branch=/^(feat|feature|fix|hotfix|bugfix)\/[\w./-]{6,}$/.test(token)&&facts.find(f=>f.branch===token)
      if(!version&&!mr&&!branch)continue
      matched++
      strong||=version||mr||!!branch.mr
      why=version?'发布版本与提交一致':mr?'仓库和 MR 编号一致':'分支和关联提交一致'
    }
    if(matched)hits.push({item,complete:matched===tokens.size,why,strong})
  }
  if(!hits.length)return base
  const first=hits[0]
  if(hits.length>1||base.item&&base.item!==first.item||base.options&&!base.options.includes(first.item))
    return {why:'提到的交付记录涉及多项需求，需选择',options:[...new Set([base.item,...(base.options||[]),...hits.map(h=>h.item)].filter(Boolean))]}
  if(base.item)return base
  if(!first.complete)return {...base,why:'交付线索尚未全部核实'}
  const waiting=items.some(i=>i.mine&&i.todo&&packets.has(i.id)&&!packets.get(i.id).pack)
  if(waiting)return {...base,why:'正在核对交付记录'}
  return first.strong?first:{candidate:first.item,why:'分支同名，待核对'}
}
const mrStates={merged:'已合入',opened:'待合入',closed:'已关闭',locked:'已锁定'}
function checkText(c){
  const env={test:'测试',staging:'预发',production:'生产'}[c.environment]
  if(env&&c.state==='confirmation')return env+'部署待确认'
  if(env&&c.state==='pipeline')return '已找到'+env+'流水线，部署结果待核实'
  return '版本与提交一致，部署状态待核实'
}
function deliverySummary(git,checks){
  const branches=git.filter(f=>f.branch)
  const one=branches.length===1?branches[0]:null
  const mr=one?.mr
  const check=checks.length===1&&one&&checks[0].repo===one.repo&&checks[0].branch===one.branch?checks[0]:null
  const target=/^sprint[\/_-]/.test(mr?.target)?'迭代分支':/^(main|master)$/.test(mr?.target)?'主干':'目标分支'
  const merge=mr?.state==='merged'?'GitLab 显示相关代码已合入'+target:mr?'关联的 MR '+mrStates[mr.state]:''
  const stage=check?check.platform+' 显示'+checkText(check):''
  return {label:[mr?'MR '+mrStates[mr.state]:'',check&&checkText(check)].filter(Boolean).join(' · '),
    text:[merge,stage].filter(Boolean).map(s=>s+'。').join(''),merge}
}

const questions={
  config:/配置|开关|生效|启用|灰度|放量|数据源|白名单|全量/,
  owner:/谁|负责人|找哪位|哪位|谁来|分工/,
  release:/部署|发布|上线|能上|发了吗|发版|回滚|生产|线上|发出去|提测|能测|可以测|环境/,
  git:/代码|合并|提交|分支|commit|合入|合了|推了|提了|MR\b|PR\b/i,
  spec:/规则|怎么用|验收标准|需求内容|范围|边界|支持|文档|怎么改|要改|场景|逻辑|限制|预期|条件|具体改|PRD|BRD/i,
  progress:/进展|进度|怎么样|到哪|排期|什么时候|有结果|完成|延期|时间|进展|多久|好了|搞定|哪一步/
}
export function intentFor(text,turns=[]){
  const detect=s=>Object.keys(questions).filter(k=>questions[k].test(s))
  const explicit=detect(text)
  if(!explicit.length&&followUp.test(text.trim())){
    for(const t of [...turns].reverse()){
      const prior=detect(t.text)
      if(prior.length)return prior
    }
  }
  return explicit.length?explicit:['progress']
}
const sources=['docs','git','release']
const labels={docs:'需求文档',git:'代码提交',release:'发布记录'}
function sourceTime(at){
  const d=new Date(at)
  if(!Number.isFinite(d.getTime()))return ''
  const pad=v=>String(v).padStart(2,'0')
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())
}
function shortFact(s){return String(s||'').replace(/\s+/g,' ').trim().slice(0,160)}
function statusText(value){
  return ({missing:'未找到直接关联记录',unavailable:'暂时无法读取',partial:'仅查到部分记录',ok:'已核对',pending:'正在查证'})[value]||'未获得记录'
}
function latestDeployments(facts,environment){
  const groups=new Map()
  for(const row of facts){
    if(row.environment!==environment||!row.component||!Number.isFinite(Date.parse(row.at)))continue
    const old=groups.get(row.component)
    if(!old||Date.parse(row.at)>Date.parse(old.at))groups.set(row.component,row)
    else if(Date.parse(row.at)===Date.parse(old.at)&&row.state!==old.state)groups.set(row.component,{...old,state:'unknown'})
  }
  return [...groups.values()].sort((a,b)=>deploymentRisk(b)-deploymentRisk(a))
}
function deploymentRisk(r){return r.state==='rolled_back'?2:r.state==='failed'?1:0}
const receiptStates={success:'部署成功',failed:'部署失败',rolled_back:'已回滚',pending:'尚未完成',unknown:'状态待核对'}
function productionRecord(r){
  return r.component+' 在 '+sourceTime(r.at)+' 的生产记录为「'+(receiptStates[r.state]||receiptStates.unknown)+'」'
}
function releaseSentence(source,prod){
  if(!source)return '正在核对生产部署记录。'
  if(!prod.length)return '生产部署还没有可核实的回执。'
  // Failures are already named at the start of the draft, even beyond the three-row summary.
  const rows=prod.slice(0,3).filter(r=>!deploymentRisk(r)).map(productionRecord)
  const limited=source.status!=='ok'||prod.slice(3).some(r=>!deploymentRisk(r))
  return (rows.length?rows.join('，')+'。':'')+(limited?'发布记录不完整。':'')+'这只说明对应组件的操作结果。'
}
function deliveryFailures(prod,facts,checks,services){
  const failures=prod.filter(deploymentRisk).map(productionRecord)
  for(const r of latestDeployments(facts,'test').filter(deploymentRisk))
    failures.push(r.component+' 的测试'+receiptStates[r.state])
  const pipelines=new Set()
  for(const s of services)if(s.check?.environment==='test'&&s.check.result==='failed')pipelines.add(s.name)
  for(const c of checks)if(c.environment==='test'&&c.result==='failed'&&c.repo)pipelines.add(c.repo)
  for(const name of pipelines)failures.push(name+' 的测试流水线失败')
  return failures
}
function specEntry(q,facts,scores,passage){
  const ranked=facts.map((x,i)=>{
    const pieces=new Set(q.match(/[a-z]{3,}/gi)||[])
    for(const s of q.matchAll(/(?=([\u3400-\u9fff]{2}))/gu))pieces.add(s[1])
    const exact=[...pieces].filter(p=>!['需求','怎么','这个','一下','什么','现在','是否','还有','已经','时候','可以','哪个','多少','文档'].includes(p)&&x.text.includes(p)).length
    return {i,x,exact,semantic:scores?.[i]||0}
  }).sort((a,b)=>(b.exact-a.exact)*0.05+b.semantic-a.semantic)
  // Only break a local tie. The adviser cannot lower the evidence threshold.
  const first=ranked[0]
  const best=ranked.find(r=>r.i===passage&&r.semantic>=.65&&r.semantic===first.semantic&&r.exact===first.exact)||first
  return best&&(best.exact>0||best.semantic>=0.78&&best.semantic-(ranked[1]?.semantic||0)>.04)?best:null
}

// An agent can point to evidence. Only this verifier can turn a record into a claim.
export function answerFor(m,link,data,pack={},scores=[],advice={}){
  const item=link.item,turns=link.turns||[]
  const intent=intentFor(m.text,turns)
  if(Object.hasOwn(questions,advice.intent)&&!Object.values(questions).some(t=>t.test(m.text)))intent.splice(0,1,advice.intent)
  const evidence=[{key:'chat',name:m.manual?'手动拟稿':'飞书 · '+m.origin,lines:[...turns,m].map(t=>({ref:t.manual?'问题':t===m?'本条来信':'同一会话',text:t.text}))}]
  const plain=suggestionFor(m,item,data)
  if(!item||m.blocked)return {text:plain,evidence,intent}
  const warning=snapshotWarning(data)
  const tasks=item.tasks||[]
  const mine=tasks.find(t=>t.owners.includes('我')&&!t.done)
  const progress=warning?'':'目前是「'+item.status+'」阶段。'+(mine?'我这边的「'+mine.name+'」还没标完成。':'')
  const records=[item.status,item.plan&&'计划上线 '+item.plan,item.actual&&'实际上线字段 '+item.actual].filter(Boolean)
  const conflict=!warning&&item.actual&&!['已完成','已上线'].includes(item.status)
  const lines=[{ref:data.sprint+' · '+sourceTime(data.updated),text:records.join(' · ')}]
  for(const t of tasks.slice(0,8))lines.push({ref:t.name,text:(t.owners.join('、')||'未分派')+' · '+(t.done?'已完成':'未完成')})
  for(const s of item.stages||[])if(s[0]==='UAT')lines.push({ref:s[0],text:({not_started:'未开始',doing:'进行中',finished:'已完成'})[s[1]]||'待确认'})
  evidence.push({key:'meegle',name:'Meegle',status:warning,lines})
  const docs=pack.docs?.facts||[],git=pack.git?.facts||[]
  const checks=pack.release?.checks||[],delivery=deliverySummary(git,checks)
  const q=turns.slice(-1).map(t=>t.text).concat(m.text).join(' ')
  const best=specEntry(q,docs,scores,advice.passage)
  for(const key of sources){
    const src=pack[key],facts=src?.facts||[]
    const rows=facts.map((x,i)=>({ref:[x.ref,sourceTime(x.at)].filter(Boolean).join(' · '),text:shortFact(key==='release'?[x.component,x.environment,x.text].join(' · '):x.text),used:key==='docs'&&i===best?.i}))
    if(key==='git')for(const [i,f] of facts.entries()){
      if(f.branch)rows[i].ref+=' · '+f.branch
      if(f.mr)rows.push({ref:f.repo+' !'+f.mr.iid+' → '+f.mr.target+' · '+sourceTime(f.mr.at),text:'MR '+mrStates[f.mr.state]})
    }
    if(key==='release')for(const c of checks)
      rows.push({ref:[c.platform,c.repo,c.version,sourceTime(c.checked)].join(' · '),text:'版本核对 · '+checkText(c)})
    if(key==='docs')rows.sort((a,b)=>Number(b.used)-Number(a.used))
    evidence.push({key,name:labels[key],status:key==='release'&&checks.length&&!facts.length?'已核对版本，缺部署回执':statusText(src?.status||'pending'),lines:rows})
  }
  const view=deliveryView(warning?{}:item,pack)
  const chosenIntent=intent.includes('owner')?'owner':intent[0]
  const receipts=pack.release?.facts||[],prod=latestDeployments(receipts,'production'),hasRelease=prod.length>0
  const failures=deliveryFailures(prod,receipts,checks,view.services)
  const blocked=failures.length>0
  const result=[]
  if(/测试消息|测试一下|能收到|收到没/.test(m.text))return {text:plain,evidence,intent,ready:!!pack.release,count:evidence.filter(e=>e.lines.length).length,missing:[]}
  const deliveryQuestion=/发布顺序|部署顺序|先发|怎么发版|哪些服务|哪些应用|哪些节点|阻塞|卡在哪|卡点|还差什么|还缺什么/.test(m.text)
  if(warning&&chosenIntent==='owner'){
    result.push('负责人需要重新核实。')
  }else if(deliveryQuestion&&chosenIntent!=='owner'){
    if(/发布顺序|部署顺序|先发|怎么发版|哪些节点/.test(m.text))
      result.push(view.steps.length?'方案里的顺序是 '+view.steps.map(s=>s.label).join(' → ')+'。':'还没核实发布顺序。')
    else if(/哪些服务|哪些应用/.test(m.text))
      result.push(view.services.length?'目前查到涉及 '+view.services.map(s=>s.name).join('、')+'。':'还没核实涉及的服务。')
    else if(view.overview&&!blocked)result.push(view.overview+'。')
    const gates=view.gates.filter(g=>!g.hard||!blocked)
    if(gates.length)result.push('还要核对的事项有 '+gates.slice(0,2).map(g=>g.label).join('，')+'。')
    else if(!blocked)result.push('还需要核对验收和部署记录。')
  }else if(chosenIntent==='owner'&&/留样|QA|质保/.test(m.text)&&view.gates.some(g=>g.role==='QA'&&g.owner)){
    result.push('这项需求的 QA 是'+view.gates.find(g=>g.role==='QA').owner+'，可以先找 QA 核实留样。')
  }else if(chosenIntent==='owner'){
    const relevant=tasks.filter(t=>t.owners.length&&t.owners.every(n=>n!=='待核实')&&
      (m.text.includes(t.name)||(/发布|上线/.test(m.text)&&/发布|上线/.test(t.name))||(/配置|开关/.test(m.text)&&/配置|开关/.test(t.name))))
    const group=relevant.length?relevant:tasks.filter(t=>!t.done&&t.owners.length&&!t.owners.includes('待核实'))
    result.push(...group.slice(0,3).map(t=>'「'+t.name+'」由'+t.owners.join('、')+'负责。'))
    if(!relevant.length)result.push('具体执行人还要核实。')
  }else if(chosenIntent==='config'&&view.configs.length&&/哪些|什么配置|改了|配了/.test(m.text)&&!/生效|上线/.test(m.text)){
    result.push('方案涉及'+view.configs.map(c=>c.label+(c.result?'（测试环境'+c.result+'）':'')).join('、')+'。实际生效范围仍需核实。')
  }else if(chosenIntent==='spec'){
    result.push(best?'按 '+best.x.ref.split(' · ')[0]+' 的描述，「'+shortFact(best.x.text)+'」。':pack.docs?'我还没查到直接对应的需求条款。':'我正在核对需求文档。')
    if(!warning)result.push('当前流程是「'+item.status+'」。')
  }else if(intent.includes('release')||chosenIntent==='config'){
    const verify=item.stages?.find(s=>s[0]==='UAT')
    if(chosenIntent==='config'){
      result.push('还不能确认已生效。')
      if(!warning)result.push(verify?.[1]==='not_started'?'Meegle 显示 UAT 还没开始。':'Meegle 里的状态是「'+item.status+'」。')
    }else if(!delivery.text&&!blocked)result.push(progress)
    if(delivery.text)result.push(delivery.text)
    if(chosenIntent==='config'&&view.configs.length&&/哪些|什么配置|改了|配了/.test(m.text))
      result.push('方案涉及'+view.configs.map(c=>c.label+(c.result?'（测试环境'+c.result+'）':'')).join('、')+'。')
    if(intent.includes('release')&&!hasRelease&&view.gates.some(g=>g.role==='QA'))
      result.push('按方案，'+view.gates.find(g=>g.role==='QA').label+'。')
    if(!warning&&item.plan&&/(时间|何时|什么时候|计划|排期|哪天|能上)/.test(m.text))result.push('单据上的计划日期是 '+item.plan+'。')
    const testingOnly=/提测|测试环境|可以测|能测/.test(m.text)&&!/上线|生产|线上/.test(m.text)
    if(testingOnly&&view.success&&!blocked)result.unshift(view.success+' 条相关的测试流水线已成功。')
    if(testingOnly&&(blocked||view.gates.some(g=>g.hard||g.service)))result.unshift('暂时还不能确认可以提测。')
    if((!testingOnly&&intent.includes('release'))||hasRelease)result.push(releaseSentence(pack.release,prod))
    else if(!blocked&&receipts.some(f=>f.environment==='test'))result.push('目前查到的是测试环境记录。')
    if(conflict)result.push('单据里的实际上线日期和流程状态不一致，需要复核。')
    if(best&&chosenIntent==='config'&&/开关|配置|灰度|白名单|启用/.test(best.x.text)){
      result.push(best.x.ref.split(' · ')[0]+' 里写的是「'+shortFact(best.x.text)+'」。')
    }
    if(chosenIntent==='config')result.push('还需要核对运行配置。')
  }else if(chosenIntent==='git'){
    if(delivery.merge)result.push(delivery.merge+'。')
    else if(git.some(f=>f.mr))result.push('查到了多个分支，合入情况需要逐项核对。')
    else result.push(git.length?'有 '+git.length+' 条关联提交，最近一条是 '+git[0].ref+'。合入情况还要核实。':pack.git?'我还没找到能对应到这项需求的提交。':'我正在核对关联提交。')
  }else if(hasRelease){
    result.push(delivery.text||(blocked?'':progress),releaseSentence(pack.release,prod))
  }else if(delivery.text&&questions.progress.test(m.text)){
    result.push(delivery.text)
    if(!warning&&/计划|何时|时间|什么时候|排期/.test(m.text)&&item.plan)result.push('单据上的计划日期是 '+item.plan+'。')
    if(conflict)result.push('单据里的实际上线日期和流程状态不一致，需要复核。')
  }else if(!questions.progress.test(m.text)&&(followUp.test(m.text)||advice.intent==='progress'))result.push(progress)
  else result.push(plain)
  if(!deliveryQuestion&&git.length&&!delivery.merge&&['release','progress'].includes(chosenIntent)&&!hasRelease&&!/谢谢|收到/.test(result[0]))
    result.push('查到了关联提交，合入情况还需确认。')
  if(blocked&&chosenIntent!=='owner'&&(deliveryQuestion||intent.includes('release')||['progress','config'].includes(chosenIntent)))
    result.unshift(failures.join('，')+'。')
  if(warning&&!result.includes(warning))result.push(warning)
  return {text:result.join(''),evidence,intent,conflict:!!conflict,ready:!!pack.release,
    deliveryLabel:!hasRelease&&!intent.includes('config')?delivery.label:'',
    missing:sources.filter(k=>!pack[k]?.facts?.length),count:evidence.filter(e=>e.lines.length).length}
}
