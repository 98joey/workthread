import {safe,judge,candidates} from './inbox.mjs'

import {backlog} from './reconcile.mjs'
import {fingerprint} from './fingerprint.mjs'
export {fingerprint}
export const defaults=()=>({groups:[],members:[],aliases:[],paused:false})
const norm=s=>String(s||'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()
export const names=text=>[...new Set(text.split(/[\n,，、]/).map(s=>s.trim()).filter(Boolean))].slice(0,100)
const exact=(names,label)=>!!label&&names.some(s=>norm(s)===norm(label))
function mentions(text,aliases){
  const s=norm(text)
  return [...aliases,'我'].some(alias=>{
    const target=norm(alias).replace(/^@/,'')
    if(!target||['all','所有人','全体成员'].includes(target))return false
    const i=s.indexOf('@'+target)
    return i>=0 && (!i||/[\s:，。,(\[]/.test(s[i-1])) && (!s[i+target.length+1]||/[\s:，。,.!?、)\]]/.test(s[i+target.length+1]))
  })
}
export function route(m,p){
  if(!m.id||!m.name||m.self)return null
  const group=m.group||p.groups.some(g=>g.id===m.id)
  const followed=p.groups.some(g=>g.id===m.id)
  const direct=group&&(m.atMe||mentions(m.text,p.aliases))
  if(group && !direct && !followed)return null
  const preferred=group&&direct&&exact(p.members,m.sender)
  return preferred?'priority':direct?'mention':group?'group':'dm'
}
const level={priority:0,mention:1,signal:2,dm:3,group:4}
export function monitor(){
  const cards=new Map(), items=new Map(), seen=new Set(), previous=new Map()
  const pending=backlog(), positions=new Map()
  const gaps=new Map()
  let recovered=0,started=false,seq=0,missed=false,skipped=0
  function add(m,kind,replay=false){
    if(!kind)return
    const signal=kind==='signal'
    const clean=m.text.replace(/@(?=[\p{L}])/gu,' ').trim()
    // Only exempt explicitly labelled ten-digit work item IDs from the numeric guard.
    const checkText=s=>s.replace(/((?:需求|工单|工作项)\s*[#：:]?\s*)\d{10}(?!\d)/gu,'$1编号')
    const blocked=signal||!safe(checkText(clean))||!safe(checkText(m.text.replaceAll('@',' ')))||m.truncated||m.unsupported
    const text=signal?'群里有提及提示，最新摘要未必对应这次提及。':
      blocked?'该消息可能包含链接、附件或敏感内容，请在飞书核对。':m.text
    const prev=!m.notification&&previous.get(m.id)
    const judgment=blocked?{label:'回原会话核对',priority:'待核对',why:'无法确认完整原文',context:''}:
      judge(clean,prev&&prev.sender===m.sender&&Date.now()-prev.time<120000?prev.text:'')
    if(!replay&&!signal&&!m.notification) previous.set(m.id,{text:blocked?'':clean,sender:m.sender,time:Date.now()})
    const id=String(++seq)
    if(previous.size>600)previous.delete(previous.keys().next().value)
    if(items.size>=100){
      const victim=[...items.values()].filter(x=>!x.edited).sort((a,b)=>level[b.kind]-level[a.kind])[0]
      if(!victim){missed=true;return}
      items.delete(victim.id);missed=true
    }
    if(blocked&&!signal)skipped++
    items.set(id,{id,sample:!!m.sample,persistent:!!m.persistent,notification:!!m.notification,source:m.id,row:m.row,name:m.name,sender:signal?'':m.sender,kind,
      text,blocked,preview:!m.row,replay,...judgment,stamp:Date.now(),stale:'',edited:false})
    return id
  }
  function ingest(m,p,replay=false){
    if(!m.id||!m.name)return
    if(m.self){
      previous.delete(m.id)
      if(!m.group) for(const x of items.values()) if(x.source===m.id&&!x.replay)x.stale='你已在此私聊发言，请核对原对话。'
      return
    }
    const kind=route(m,p)
    if(!kind)return
    if(m.row&&!replay){
      const key=JSON.stringify([m.id,m.row])
      if(seen.has(key)){
        for(const item of items.values())if(item.source===m.id&&item.row===m.row&&item.text!==m.text&&!item.blocked)item.stale='消息内容有变化，请回飞书核对。'
        return
      }
      seen.add(key)
      if(seen.size>3000)seen.delete(seen.values().next().value)
    }
    // Pair opposite sources one-to-one. Repeated messages on one channel are distinct.
    if(!replay||!m.row){
      if(m.persistent){
        const existing=[...items.values()].find(x=>x.notification&&!x.persistent&&x.name===m.name&&x.sender===m.sender&&x.text===m.text&&Date.now()-x.stamp<90000)
        if(existing){existing.persistent=true;return}
      }
      const match=[...items.values()].find(x=>x.notification!==!!m.notification&&!x.paired&&
        !x.stale&&!x.blocked&&x.kind===kind&&x.name===m.name&&x.text===m.text&&
        (kind==='dm'||x.sender===m.sender)&&Date.now()-x.stamp<20000&&
        (x.source===m.id||x.source.startsWith('notice:')||m.id.startsWith('notice:')))
      if(match){
        match.paired=true
        if(!m.notification){
          match.source=m.id;match.preview=!m.row;match.row=m.row;match.notification=false
          if(m.unsupported||m.truncated)match.stale='正文不完整，请回飞书核对。'
        }
        return match.id
      }
    }
    return add(m,kind,replay)
  }
  function feed(rows,p){
    for(const m of rows){
      if(!m.id||!m.name)continue
      const prior=cards.get(m.id)
      const sig=fingerprint(JSON.stringify([m.sender,m.text]))
      const signal=!!m.marker
      cards.set(m.id,{sig,signal,unread:m.unread})
      if(!m.unread&&!signal)continue
      let alert
      if(signal&&!prior?.signal&&!m.atMe&&!mentions(m.text,p.aliases)){
        alert=add(m,'signal')
      }
      if(m.active||!m.unread)continue
      const delta=m.unread-(prior?.unread||0)
      if(prior?.sig===sig&&delta<=0&&!alert)continue
      const eligible=route(m,p)
      if(!eligible&&!signal&&!pending.has(m.id))continue
      if(delta>1){
        if(m.unread>100||gaps.size>=600)missed=true
        else gaps.set(m.id,Math.max(m.unread,gaps.get(m.id)||0))
      }
      const item=eligible&&!(prior?.sig===sig&&delta<=0)?ingest(m,p,!started||!prior&&!m.recent):null
      pending.record(m,item,signal)
      if(item)positions.delete(m.id)
    }
    if(rows.length)started=true
    while(cards.size>600)cards.delete(cards.keys().next().value)
  }
  return {
    canSilence(id){const item=items.get(id);return !!item&&!item.blocked&&!item.stale},
    feed,ingest,sequence:()=>seq,
    remember(id,row){
      if(!row)return
      positions.delete(id)
      positions.set(id,{row,at:Date.now()})
      if(positions.size>300)positions.delete(positions.keys().next().value)
    },
    returnTo(id,rows,p){
      const last=positions.get(id)
      if(!last||Date.now()-last.at>1800000||pending.has(id))return
      const i=rows.findIndex(m=>m?.id===id&&m.row===last.row)
      if(i<0){missed=true;return}
      for(const m of rows.slice(i+1)){
        if(!m||m.id!==id){missed=true;continue}
        const next=ingest(m,p)
        if(next){items.get(next).recovered=true;recovered++}
      }
    },
    needsRecovery:id=>pending.has(id),
    recover(id,rows,p){
      let offset=rows.length
      const latest=[...items.values()].reverse().find(x=>x.source===id&&x.preview&&x.kind!=='signal')
      const covered=pending.recover(id,rows,(m,ref)=>{
        const order=Number(latest?.id||seq)-(--offset)/(rows.length+1)
        const key=JSON.stringify([id,m.row])
        if(ref){
          seen.add(key)
          const item=items.get(ref)
          if(item){item.row=m.row;item.preview=false;item.order=order}
        }else if(!seen.has(key)&&route(m,p)){
          seen.add(key)
          const next=add(m,route(m,p),true)
          if(next){items.get(next).order=order;items.get(next).recovered=true;recovered++}
        }
        if(seen.size>3000)seen.delete(seen.values().next().value)
      })
      if(covered>=gaps.get(id))gaps.delete(id)
    },
    resetBaseline(){cards.clear();started=false;previous.clear()},
    stale(source,row){for(const item of items.values())if(item.source===source&&item.row===row)item.stale='消息已变化，请回飞书核对。'},
    gap(){missed=true},
    clearGap(){missed=false;gaps.clear()},
    apply(op,id,value){
      const item=items.get(id)
      if(op==='clear'){items.clear();previous.clear();pending.reset();positions.clear();return}
      if(!item)return
      if(op==='dismiss')items.delete(id)
      if(op==='generate'&&!item.options&&!item.stale&&!item.blocked){
        item.options=candidates(item);item.draft=item.options[0].text
      }
      if(op==='edit'&&item.options&&typeof value==='string'){
        item.draft=value.slice(0,1500);item.edited=true
      }
    },
    status(){return {missed:missed||gaps.size>0,count:[...items.values()].filter(m=>!m.replay&&!m.stale&&m.kind!=='group').length}},
    snapshot(){
      const list=[...items.values()].sort((a,b)=>level[a.kind]-level[b.kind]||Number(a.replay)-Number(b.replay)||Number(b.order??b.id)-Number(a.order??a.id))
      return {list,recovered,skipped,missed:missed||gaps.size>0,count:list.filter(m=>!m.replay&&!m.stale&&m.kind!=='group').length}
    }
  }
}
