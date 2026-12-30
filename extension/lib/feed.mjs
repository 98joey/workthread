// Feishu web has no public DOM contract. Prefer semantic hooks over generated classes.
export function identity(){
  const img=document.querySelector('.navHeader_avatarContainer .ud__avatar img')
  if(!img?.src?.startsWith('https:'))return ''
  return location.origin+'|'+new URL(img.src).pathname
}
export function feedCards(){
  const now=new Date()
  return [...document.querySelectorAll('.a11y_feed_card_item')].flatMap(el=>{
    const id=el.closest('[data-feed-id]')?.dataset.feedId
    const main=el.querySelector('.a11y_feed_card_main')
    if(!id||!main||!el.getClientRects().length)return []
    const name=(main.querySelector('._2b17aec6')||main.querySelector(':scope>div:first-child>div:first-child>div:first-child>div:first-child'))?.innerText.trim()
    if(!name)return []
    const summary=main.querySelector('._5e10f104')||main.querySelector(':scope>div:nth-child(2)>div:first-child span')
    const raw=summary?.innerText.trim()||''
    const first=summary?.querySelector('span>span')?.textContent.trim()||''
    const author=/^([^:：\n]{1,60})[:：]$/.exec(first)
    const marker=!!el.querySelector('.feed-mention-wrap')
    const sender=author?.[1]?.trim()||''
    const text=sender?raw.slice(first.length).trim():raw
    const group=!!(sender||marker||el.querySelector('[data-chat-type="group"]'))
    const badge=el.querySelector('.avatarWithBadge sup')
    const unread=badge?.getClientRects().length?(Number.parseInt(badge.innerText,10)||1):0
    const time=main.querySelector('._49737e67')?.innerText.trim()||''
    const minutes=/^(\d{1,2}):(\d{2})$/.exec(time)
    const age=minutes?(now.getHours()*60+now.getMinutes()-Number(minutes[1])*60-Number(minutes[2])+1440)%1440:Infinity
    return [{id,name,group,marker,text,sender,unread,time,recent:age<=2||/刚刚|^\d+秒前$/.test(time),
      self:/^(我|Me)$/i.test(sender)||!!main.querySelector('[data-icon="FeedReadOutlined"],[data-icon="FeedUnreadOutlined"]'),
      unsupported:!summary||/^\[(图片|文件|视频|表情|语音|富文本|卡片|链接)\]/.test(text),
      truncated:/…$|\.\.\.$/.test(text),active:el.dataset.feedActive==='true'}]
  })
}
export function opened(cards,anchor){
  const title=document.querySelector('.chatWindow_chatName')?.innerText.trim()
  const candidates=cards.filter(c=>c.name===title)
  if(!title||candidates.length>1)return
  let match=candidates[0]
  if(cards.some(c=>c.active)&&!match?.active)return
  const nodes=[...document.querySelectorAll('.messageItem-wrapper[data-id]')].filter(n=>n.getClientRects().length)
  if(!nodes.length)return
  const group=!nodes.some(n=>n.querySelector('.message-is-p2p'))
  if(!match){
    if(anchor?.name!==title||anchor.group!==group||!nodes.some(n=>n.dataset.id===anchor.tail))return
    match={id:anchor.id}
  }
  match.active=true;match.group=group
  return {id:match.id,nodes,group,name:title}
}
export function bubble(chat,n){
  const body=n.querySelector('.message-content')
  const self=!!n.querySelector('.message-self')
  if(!self&&!n.querySelector('.message-not-self'))return
  const sender=chat.group?(n.querySelector('.message-info .message-name,.message-info .message-sender-name,.message-info [data-sender-name]')?.innerText.trim()||''):chat.name
  const text=body?.innerText.trim()||''
  return {id:chat.id,name:chat.name,row:n.dataset.id,group:chat.group,sender,self,text,
    atMe:!!body?.querySelector('.at-me,.mention-me,[data-is-me="true"]'),
    unsupported:!body||!!body.querySelector('a[href],img,video,iframe')||!!n.querySelector('.referencePreviewTitle__name')}
}
