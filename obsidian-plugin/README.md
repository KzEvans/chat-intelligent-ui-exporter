# Chat Intelligent UI for Obsidian

在 Obsidian 桌面版笔记内重放 ChatGPT 的 Intelligent UI 卡片，不打开浏览器、不调用 ChatGPT 服务。

1. Edge 打开 `edge://extensions`、开启**开发人员模式**，点**加载解压缩的扩展**，选仓库中的 `extension/`（或解压测试包后选里面的 `extension/`）。如已安装商店版，测试时先停用它，避免两个扩展都注入页面。
2. 运行 `npm run build:obsidian`，或取 `releases/chat-intelligent-ui-obsidian-0.1.2.zip`。把解压得到的整个 `chat-intelligent-ui/` 放到目标库的 `.obsidian/plugins/` 中。重新打开 Obsidian 后，在**设置 → 第三方插件**启用 **Chat Intelligent UI**。
3. 在扩展中选择 **Obsidian → 保存**，首次授权写入目标库。用 **打开** 或从 Obsidian 打开生成的笔记，切到**阅读视图**。若想先试插件而不重导对话，可以把示例 ZIP 解压到库里，打开其中的 `Chat UI Demo.md`。

笔记保存的是 `chat-ui` 代码块；它引用同目录的 `ui/chat-ui-N.json` 和 `assets/`。若移动或同步笔记，请一起移动这两个目录。已有的纯图片导出需重新导出。扩展的普通 Markdown（`.md` / ZIP）、HTML 和 PDF 格式不变。

复用原扩展的 HTML 卡片渲染器，支持其已实现的本地组件（滑块、开关、选项卡、表单、图表和同一条消息内的状态联动），从默认状态开始。不保证和 ChatGPT 像素级一致；发送新消息只显示本来会发出的文字，不发送请求。原生演示、地图和独立嵌入应用保留原有预览／链接，不在 Obsidian 里运行。启用插件后，阅读视图只显示卡片；加载失败时才显示备用截图。卡片文字仍在 Markdown 源码中，供搜索与复制。没有插件时仍可以展开原笔记里的备用截图和文字。

Markdown 文件不直接执行脚本。插件会在不允许访问 Obsidian DOM 的沙箱 iframe 中设置卡片界面，卡片程序在受 CSP 限制的 Worker 中运行。Worker 只接收这张卡片的数据，不加载远程资源。
