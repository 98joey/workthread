import { defineConfig } from 'wxt'

export default defineConfig({
  vite: () => ({build: {modulePreload: false}}),
  manifest: {
    content_security_policy: {extension_pages: "script-src 'self'; object-src 'none'; connect-src http://127.0.0.1:19374"},
    name: 'Workthread · 接续',
    description: '汇总飞书网页私聊、关注群和提及，优先显示指定成员。只在本地拟稿。',
    minimum_chrome_version: '116',
    optional_permissions: ['contentSettings'],
    host_permissions: ['https://*.feishu.cn/*','http://127.0.0.1/*'],
    permissions: ['sidePanel','storage','scripting'],
    action: { default_title: '打开接续' }
  }
})
