// No permission changes and no interaction with an existing notification.
// Only a synchronous acceptance by the reader can replace a page popup.
export function observePage(win){
  const marker=Symbol.for('workthread.notification.v5')
  if(win[marker])return
  const Native=win.Notification
  if(!Native)return
  win[marker]=true
  const ask=type=>!win.dispatchEvent(new Event('workthread:'+type,{cancelable:true}))
  function report(title,body,quiet=false){
    try{
      if(Native.permission!=='granted'||typeof title!=='string'||typeof body!=='string')return false
      if(!quiet&&!ask('ready'))return false
      const detail=JSON.stringify({title,body})
      if(detail.length>4000)return false
      return !win.dispatchEvent(new CustomEvent('workthread:notice',{detail,cancelable:quiet}))
    }catch{return false}
  }
  function attempt(args){
    try{
      const body=Object.getOwnPropertyDescriptor(args[1]||{},'body')?.value
      if(!ask('quiet'))return null
      if(typeof body!=='string')return null
      return report(args[0],body,true)
    }catch{return null}
  }
  // The page can still register listeners or retire its handle. Never synthesize
  // clicks, display receipts or close events that could trigger app actions.
  class LocalNotice extends EventTarget{
    constructor(title,options){
      super()
      this.title=title
      this.body=options.body
      this.tag=options.tag||''
      this.data=options.data
      this.silent=true
    }
    close(){}
  }
  win.Notification=new Proxy(Native,{
    construct(target,args,ctor){
      const accepted=attempt(args)
      if(accepted)return new LocalNotice(...args)
      let legacy=false
      const observed=()=>{legacy=true}
      win.addEventListener('workthread:notice',observed)
      let result
      try{result=Reflect.construct(target,args,ctor)}
      finally{win.removeEventListener('workthread:notice',observed)}
      if(accepted===null&&!legacy)report(result.title,result.body)
      return result
    }
  })
  const proto=win.ServiceWorkerRegistration?.prototype
  if(typeof proto?.showNotification==='function'){
    const show=proto.showNotification
    proto.showNotification=function(...args){
      const accepted=attempt(args)
      if(accepted)return Promise.resolve()
      const result=Reflect.apply(show,this,args)
      if(accepted===null)result.then(()=>report(args[0],args[1]?.body),()=>{}).catch(()=>{})
      return result
    }
  }
}
