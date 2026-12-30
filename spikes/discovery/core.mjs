// Input contract for controlled replay only. No real service selectors or credentials.
export function messages() {
  const seen = new Map()
  const key = (m,id) => JSON.stringify([m.account,m.chat,m.topic,id])
  function resolve(m,visited=new Set()) {
    const k=key(m,m.id)
    if (visited.has(k) || m.removed) return null
    visited.add(k)
    const ids=[...new Set(m.text.match(/\bR-\d+\b/g))]
    if (ids.length) return ids.length===1 ? ids[0] : null
    const parent=seen.get(key(m,m.reply))
    return parent ? resolve(parent,visited) : null
  }
  return {
    accept(m) {
      if (![m.account,m.chat,m.topic,m.id].every(Boolean) ||
          !Number.isSafeInteger(m.rev) || !Number.isSafeInteger(m.seq)) return 'unknown'
      const k=key(m,m.id)
      const prev=seen.get(k)
      if (prev && prev.rev>=m.rev) return 'duplicate'
      seen.set(k,{...m})
      return m.removed ? 'withdrawn' : prev ? 'edited' : 'new'
    },
    issue(m) {
      const stored=seen.get(key(m,m.id))
      return stored ? resolve(stored) : null
    }
  }
}

// The synthetic source exposes a monotonic sequence and a known starting boundary.
// Neither property is assumed to exist in a real web client.
export function watch(root,scope,baseline,emit) {
  const inbox=messages()
  let gap=false
  const scan=()=>{
    for (const el of root.querySelectorAll('[data-row]')) {
      const d=el.dataset
      if (d.account!==scope.account || d.chat!==scope.chat) continue
      const msg={...d,seq:d.seq ? Number(d.seq):NaN,rev:d.rev ? Number(d.rev):NaN,
        text:el.textContent,removed:d.removed==='true'}
      const action=inbox.accept(msg)
      if(action==='unknown'){gap=true;continue}
      if(action==='duplicate'||msg.seq<=baseline||d.direction==='self') continue
      if(d.direction!=='other'){gap=true;continue}
      emit({action,id:msg.id,issue:inbox.issue(msg)})
    }
  }
  const observer=new MutationObserver(scan)
  function start(){
    observer.observe(root,{subtree:true,childList:true,attributes:true,characterData:true})
    scan()
  }
  start()
  return {stop(){observer.disconnect();gap=true},start,get gap(){return gap}}
}

// Normalized, ordered pages. A missing page is a gap, never an empty list.
export function discover(api) {
  const gaps=[]
  function all(route) {
    const rows=[]
    for(let n=1;n<=100;n++){
      const page=api(route,n)
      if(!page || !Array.isArray(page.rows)) break
      rows.push(...page.rows)
      if(page.more===false) return rows
      if(page.more!==true) break
    }
    gaps.push(route)
    return rows
  }
  const unique=items=>[...new Set(items)]
  const cycles=unique(all('mine').flatMap(id=>all('cycles/'+id)))
  const iterations=cycles.map(cycle=>{
    const ids=unique(all('members/'+cycle))
    const steps=new Map()
    const requirements=ids.map(id=>{
      const nodes=all('nodes/'+id)
      const sheets=unique(all('sheets/'+id))
      for(const sheet of sheets){
        if(!steps.has(sheet)) steps.set(sheet,all('steps/'+sheet))
      }
      return {id,nodes,sheets}
    })
    const planned=new Map()
    for (const [sheet,list] of steps) for(const step of list) {
      const related=requirements.filter(r=>r.sheets.includes(sheet)&&step.refs.includes(r.id))
      const k=JSON.stringify([sheet,step.id])
      const value={...step,sheet,linked:related.map(r=>r.id)}
      if(planned.has(k)&&JSON.stringify(planned.get(k))!==JSON.stringify(value)){
        gaps.push('conflicting step '+k)
        planned.set(k,{sheet,id:step.id,linked:[],conflict:true})
      }else planned.set(k,value)
    }
    return {cycle,requirements,steps:[...planned.values()]}
  })
  return {iterations,gaps}
}

export function verify(change,task,claim,config) {
  const assigned=task?.key===change.key ? task.owner:null
  const contested=!!assigned && claim?.key===change.key && !!claim.owner && claim.owner!==assigned
  const matched=['app','env','cluster','namespace','key'].every(k=>change[k] && change[k]===config?.[k])
  return {owner:contested?null:assigned,contested,
    publication:!matched || config.published===undefined?'unknown':
      config.published===change.target?'published':
      config.draft===change.target?'draft':'different',
    runtime:'unknown'}
}

// Normalize the two Meegle read paths. Scope must be verified via metadata first.
export function membership({field,relation,target}) {
  const unknown={state:'unknown',ids:[]}
  if (!target?.project_key || !target.work_item_type || !field || !relation?.pagination) return unknown
  const rows=relation.list===null?[]:relation.list
  const values=field.value===null?[]:field.value
  if (!Array.isArray(rows)||!Array.isArray(values)||rows.length!==relation.pagination.total) return unknown
  if (rows.some(r=>r.project_key!==target.project_key||r.work_item_type_key!==target.work_item_type)) return unknown
  if ([...rows,...values].some(r=>typeof r.id==='number' ? !Number.isSafeInteger(r.id) :
    typeof r.id!=='string'||!r.id.trim())) return unknown
  const set=arr=>[...new Set(arr.map(r=>String(r.id)))].sort()
  const ids=set(values)
  if (JSON.stringify(ids)!==JSON.stringify(set(rows))) return {state:'conflict',ids:[]}
  return {state:!ids.length?'unlinked':ids.length===1?'single':'multiple',ids}
}
