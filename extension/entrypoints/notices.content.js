import {observePage} from '../lib/page-notices.mjs'
export default defineContentScript({
  matches:['https://*.feishu.cn/next/messenger*'],
  world:'MAIN',
  runAt:'document_start',
  main(){observePage(window)}
})
