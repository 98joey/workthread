// A single exact origin. clear() removes only this extension's own notification rule.
export function validSite(origin){
  try{
    const u=new URL(origin)
    return origin===u.origin&&u.protocol==='https:'&&!u.port&&u.hostname.endsWith('.feishu.cn')
  }catch{return false}
}
const setting='mutedSite'
export async function mute(api,origin){
  if(!validSite(origin))throw Error('site')
  if(!await api.permissions.request({permissions:['contentSettings']}))return false
  const previous=(await api.storage.local.get(setting))[setting]
  if(previous&&previous!==origin)throw Error('conflict')
  const notifications=api.contentSettings.notifications
  await notifications.set({primaryPattern:origin+'/*',setting:'block',scope:'regular'})
  try{
    if((await notifications.get({primaryUrl:origin+'/'})).setting!=='block')throw Error('policy')
    await api.storage.local.set({[setting]:origin})
  }catch(e){await notifications.clear({scope:'regular'});throw e}
  return true
}
export async function unmute(api){
  if(await api.permissions.contains({permissions:['contentSettings']})){
    await api.contentSettings.notifications.clear({scope:'regular'})
    await api.permissions.remove({permissions:['contentSettings']})
  }
  await api.storage.local.remove(setting)
}
export function mountQuiet(api){
  const btn=document.getElementById('quiet')
  let active='',site='',revision=0
  btn.onclick=async()=>{
    const origin=site
    btn.disabled=true
    try{
      if(active){await unmute(api);active=''}
      else if(await mute(api,origin))active=origin
      else {btn.textContent='未授权，点此重试静音';return}
      render()
    }catch{btn.textContent='设置失败，请检查网站通知权限'}
    finally{btn.disabled=false}
  }
  function render(){
    btn.hidden=!active&&!validSite(site)
    btn.textContent=active?'撤销 '+new URL(active).hostname+' 网站静音':'阻止本站通知（停用通知补收）'
    btn.title='列表监听继续运行，网站通知来源会停用'
  }
  return async origin=>{
    if(site===origin)return
    site=origin
    const seq=++revision
    const saved=(await api.storage.local.get(setting))[setting]
    const enabled=validSite(saved)&&await api.permissions.contains({permissions:['contentSettings']})
    if(seq===revision){active=enabled?saved:'';render()}
  }
}
