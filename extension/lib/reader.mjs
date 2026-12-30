import {desktop} from './desktop.mjs'
import {persistent} from './persistent.mjs'
import {parseNotice} from './notices.mjs'
import {defaults,monitor,fingerprint} from './monitor.mjs'
import {identity,feedCards,opened,bubble} from './feed.mjs'

export function reader(notify,store,ctx,push){
  const client=push?desktop(push):null
  const invalid=()=>!!ctx?.isInvalid
  const opts=ctx?{signal:ctx.signal}:undefined
  let checks=new Set(),checkUntil=0
  let collect,lastCheck=0,quietCount=0,workerCount=0
  let prefs=defaults(),binding='',key='',box,session='',cards=[],lastBadge='',hint=false
  let anchor,current='',tail='',seen=new Map(),lastTitle=0,notice='',busy=false,lastScan=0,lastScanAt=0
  let previewId='',lastPreview='',lost=false
  let retryAt=0,checkedAt=0,protectionFailed=false
  function badge(){
    if(!invalid()&&key&&(box||!session))client?.update(key,box,session)
    const status=box?.status()
    const value={watching:!!box,count:status?.count||0,gap:!!box&&(hint||lost||status.missed)}
    if(JSON.stringify(value)!==lastBadge||box&&Date.now()-checkedAt>60000){
      lastBadge=JSON.stringify(value);checkedAt=Date.now()
      const expected=session
      Promise.resolve(notify(value)).then(ok=>{
        if(session===expected)protectionFailed=ok===false
      })
    }
  }
  function clear(){
    checks.clear()
    collect=null;lastCheck=quietCount=workerCount=0
    anchor=null;box=null;session='';current='';tail='';seen.clear();hint=false;lost=false
    previewId='';lastPreview='';lastScanAt=0;lastScan=0;notice='';lastTitle=0
    badge()
  }
  function start(config){
    clear()
    prefs=config
    session=crypto.randomUUID()
    if(!prefs.paused){box=monitor();collect=persistent();if(document.wasDiscarded)box.gap()}
  }
  const changed=changes=>{
    if(invalid())return
    if(!key||!Object.hasOwn(changes,key))return
    const next=changes[key].newValue
    if(!next){clear();prefs=defaults();cards=[]}
    else if(!session||next.paused!==prefs.paused)start(next)
    else prefs=next
    schedule()
  }
  store.onChanged?.addListener(changed)
  function sync(){
    if(invalid())return false
    const actual=identity()
    if(binding===actual&&key&&!busy)return true
    if(actual!==binding){
      clear();retryAt=0;key='';cards=[];prefs=defaults();binding=actual
    }
    if(actual&&!key&&!busy&&Date.now()>=retryAt){
      busy=true
      crypto.subtle.digest('SHA-256',new TextEncoder().encode(actual)).then(async bytes=>{
        const k='watch-'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
        if(invalid())return
        const config=(await store.get(k))[k]
        if(invalid())return
        if(actual!==identity()||binding!==actual)return
        key=k
        if(config){
          start(config)
          const pair=await push?.({type:'hello',scope:k})
          if(pair?.check?.until>Date.now()&&k===key&&box){checks=new Set(pair.check.names);checkUntil=pair.check.until}
          const group=pair?.group
          if(!group||invalid()||k!==key||!session||identity()!==binding)return
          const marker='paired-'+k
          if((await store.get(marker))[marker]||!session||k!==key)return
          const next=prefs.groups.some(g=>g.id===group.id)?prefs:{...prefs,groups:[...prefs.groups,group]}
          await store.set({[marker]:true,[k]:next})
          if(!invalid()&&k===key&&session)prefs=next
        }
      }).catch(()=>{retryAt=Date.now()+15000;notice='无法恢复设置，将自动重试。'}).finally(()=>{busy=false;schedule()})
    }
    return false
  }
  function scan(){
    if(!sync())return
    if(!box)return
    const now=Date.now()
    if(lastScanAt&&now-lastScanAt>65000)box.gap()
    lastScanAt=now
    cards=feedCards()
    const chat=opened(cards,anchor)
    lost=!cards.length&&!chat
    if(lost)box.gap()
    const unread=Number(document.title.match(/[（(](\d+)[)）]/)?.[1]||0)
    const before=box.sequence()
    box.feed(cards,prefs)
    if(now>checkUntil)checks.clear()
    for(const m of cards){
      if(!checks.has(m.name)||m.active||!m.text||m.self||cards.filter(x=>x.name===m.name).length!==1)continue
      checks.delete(m.name)
      if(!m.unread)box.ingest({...m,sample:true},prefs,true)
    }
    if(chat){
      const rows=chat.nodes
      const index=rows.findIndex(n=>n.dataset.id===tail)
      const same=current===chat.id
      if(same&&tail&&index<0)box.gap()
      if(!same)seen.clear()
      const parsed=rows.map(n=>bubble(chat,n))
      if(!same)box.returnTo(chat.id,parsed,prefs)
      const recovered=box.needsRecovery(chat.id)&&box.recover(chat.id,parsed,prefs)
      for(const [i,m] of parsed.entries()){
        if(!m)continue
        const old=seen.get(m.row)
        if(old!==undefined && old!==fingerprint(m.text))box.stale(m.id,m.row)
        if(!recovered&&same&&index>=0&&i>index&&old===undefined)box.ingest(m,prefs)
        seen.set(m.row,fingerprint(m.text))
      }
      while(seen.size>180)seen.delete(seen.keys().next().value)
      current=chat.id
      tail=rows.at(-1)?.dataset.id
      box.remember(current,tail)
      anchor={id:current,name:chat.name,group:chat.group,tail}
    }else{anchor=null;current='';tail='';seen.clear()}
    if(lastScan && unread-lastTitle>box.sequence()-before&&!box.status().missed)hint=true
    if(collect&&globalThis.Notification?.permission==='granted'&&(unread>lastTitle||now-lastCheck>=14000)){
      const owner=box
      lastCheck=now
      collect(globalThis.navigator?.serviceWorker,raw=>{
        if(invalid()||owner!==box||identity()!==binding)return
        const m=parseNotice(raw,prefs,cards)
        if(m&&box.ingest({...m,persistent:true},prefs)){workerCount++;badge()}
      }).catch(()=>{if(owner===box)notice='后台通知暂不可读，继续接收网页消息。'})
    }
    lastTitle=unread;lastScan=now
    badge()
  }
  // One scan per relevant mutation batch, even when background timers are throttled.
  let queued=false,away=false
  function schedule(){
    if(invalid()||queued||away)return
    queued=true
    queueMicrotask(()=>{queued=false;if(!away)scan()})
  }
  const relevant='.a11y_feed_card_item,[data-feed-id],.messageItem-wrapper,.chatWindow_chatName,.navHeader_avatarContainer,title'
  const watcher=new MutationObserver(records=>{
    for(const r of records){
      const el=r.target.nodeType===1?r.target:r.target.parentElement
      if(el?.closest(relevant)){schedule();return}
      for(const n of [...r.addedNodes,...r.removedNodes]){
        if(n.nodeType===1&&(n.matches(relevant)||n.querySelector(relevant))){schedule();return}
      }
    }
  })
  watcher.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,
    attributeFilter:['data-id','data-feed-id','data-feed-active','title','data-is-me','src','class']})
  document.addEventListener('freeze',()=>{if(box){scan();box.gap();badge()}},opts)
  document.addEventListener('resume',schedule,opts)
  document.addEventListener('visibilitychange',schedule,opts)
  window.addEventListener('online',schedule,opts)
  window.addEventListener('offline',()=>{if(box){box.gap();badge()}},opts)
  window.addEventListener('pagehide',()=>{away=true;clear();binding='';key=''},opts)
  window.addEventListener('pageshow',()=>{away=false;schedule()},opts)
  window.addEventListener('workthread:ready',e=>{
    if(!invalid()&&box&&identity()===binding)e.preventDefault()
  },opts)
  window.addEventListener('workthread:quiet',e=>{
    if(!invalid()&&box&&prefs.quiet!==false&&identity()===binding)e.preventDefault()
  },opts)
  window.addEventListener('workthread:notice',e=>{
    if(invalid()||!box||identity()!==binding)return
    const m=parseNotice(e.detail,prefs,cards)
    if(m){
      const id=box.ingest(m,prefs)
      if(e.cancelable&&prefs.quiet!==false&&box.canSilence(id)){
        quietCount++
        e.preventDefault()
      }
      badge()
    }
  },opts)
  const timer=setInterval(schedule,15000)
  ctx?.onInvalidated(()=>{
    away=true
    watcher.disconnect()
    clearInterval(timer)
    if(globalThis.chrome?.runtime?.id)store.onChanged?.removeListener(changed)
    box=null;session='';binding='';key='';cards=[];seen.clear();prefs=defaults()
  })
  schedule()
  return async function receive({op,session:expected,id,value,expected:scope}){
    if(invalid())return null
    sync()
    const k=key
    if(k&&op==='start'&&!session&&scope===k){
      const saved=defaults()
      await store.set({[k]:saved})
      if(k===key&&identity()===binding){if(!session)start(saved);scan()}
    }else if(session&&expected===session&&k){
      if(op==='stop'){clear();prefs=defaults();cards=[];await store.remove(k)}
      if(op==='save'||op==='pause'||op==='quiet'){
        const next=op==='quiet'?{...prefs,quiet:prefs.quiet===false}:op==='pause'?{...prefs,paused:!prefs.paused}:{...prefs,groups:value.groups,members:value.members,aliases:value.aliases}
        await store.set({[k]:next})
        if(k===key&&identity()===binding){
          if(op==='pause'&&prefs.paused!==next.paused)start(next)
          else prefs=next
          scan()
        }
      }
      if(box){
        if(op==='ack'){hint=false;box.clearGap()}
        if(op==='replay'){
          const chat=opened(cards,anchor)
          const msg=chat&&[...chat.nodes].reverse().map(n=>bubble(chat,n)).find(m=>m&&!m.self)
          lastPreview=msg?box.ingest(msg,prefs,true):''
          previewId=lastPreview
          notice=lastPreview?'':'当前会话没有符合范围的可见来信。'
        }
        box.apply(op,id,value)
      }
    }
    sync();badge()
    const result={desktop:client?.connected,quietCount,workerCount,permission:globalThis.Notification?.permission,protectionFailed,origin:location.origin,session,scope:key,settings:session?prefs:null,notice,hint,lost,
      available:cards.map(c=>({id:c.id,name:c.name,group:c.group})),hidden:document.hidden,
      replayed:previewId,...box?.snapshot()}
    previewId=''
    return result
  }
}
