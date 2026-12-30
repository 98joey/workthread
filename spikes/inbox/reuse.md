# 飞书个人消息接入的开源选型

2026-12-29 调研。候选来自 GitHub 仓库检索、源码、项目问题单与 CLI 命令定义。星标是关注度信号。是否能接管本人已有私聊，取决于身份、授权和真实测试。

## 先验证官方读取路径

- [Lark CLI](https://github.com/larksuite/cli) 约 1.85 万星，MIT。[私聊历史命令源码](https://github.com/larksuite/cli/blob/main/shortcuts/im/im_chat_messages_list.go)支持 user 身份，按用户 open_id 解析单聊，也能直接指定 chat_id，支持时间窗、分页。用户私聊权限为 im:message.p2p_msg:get_as_user。仅做参数预演，未用真实用户授权读取会话。
- [收件事件定义](https://github.com/larksuite/cli/blob/main/cmd/event/testdata/golden/schema_im_message_receive_json.golden)列出 bot 身份。机器人可见的消息与本人已有私聊是两种范围。[已读状态查询](https://github.com/larksuite/cli/blob/main/shortcuts/im/im_messages_read_status.go)用于交叉验证。能读取历史不代表能订阅，也不能据此保证已读状态不变。
- [官方 Node SDK](https://github.com/larksuite/node-sdk/blob/main/docs/channel.md) MIT。Channel 面向机器人。可评估公开导出的 normalize 对官方原始事件的支持。DOM 与 CLI 历史结果需各自映射。[会话串行和聚合](https://github.com/larksuite/node-sdk/blob/main/channel/safety/chat-pipeline.ts)及[去重缓存](https://github.com/larksuite/node-sdk/blob/main/channel/safety/dedup-cache.ts)可作参考，内部模块不作为稳定依赖。
- [OpenClaw Lark](https://github.com/larksuite/openclaw-lark) 约 2400 星，MIT。只参考工作流和授权错误处理。[私聊历史问题单](https://github.com/larksuite/openclaw-lark/issues/356)涉及当时插件版本的身份与权限映射。不能据此推断新版 CLI 一定失败。

## 保留 Web 入口，缩小扩展职责

- [WXT](https://github.com/wxt-dev/wxt) 约 1.09 万星，MIT。若常驻感知需要扩展，采用其工程框架。只观察已授权范围内的变化。未读数只产生待查看提示，禁止为消除未读自动打开会话。
- [Feishu Notify](https://github.com/rockyshi1993/feishu-notify-extension) MIT。可参考通知与标签标题变化的组合、过滤规则和测试。其可见名匹配、网页结构依赖、外发 Webhook 不适合直接沿用。
- [Jev](https://github.com/Hatuw/jev-chat-feishu) MIT。可参考单条消息主动触发、先判断再拟稿、人工发送。以上两个项目检索时分别为 0 星和 1 星，缺少广泛采用证据。

## 下一次实测

1. 在获准的测试私聊中先让对方发送带编号的测试消息，保持会话未打开。以应用内唯一身份核对目标。明确授权前不扩大范围。
2. 先记录未读基线，以 user 身份仅查该会话的窄时间窗，关闭表情补查和资源下载。比对查询前后未读、对方已读回执，不能仅以请求为 GET 认定无副作用。
3. 两次重叠查询对照消息 ID、发送人、引用关系、编辑和撤回。对比网页提示、接口结果和发送端记录。避免将 DOM 行 ID 直接当成 API 消息 ID。
4. 可用时由 Web 提示触发定向读取，按会话合并查询并遵循限流。授权缺失、外部会话受限或内容不一致时标出缺口，保留主动选消息的路径。只输出本地建议，不自动发送。
