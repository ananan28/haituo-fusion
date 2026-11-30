# 海拓 1.7.4 协议库更新（诊断版）
从海拓 1.6.9 的 acba10a 构建，使用该版的平台注册表（Signal、WhatsApp、Telegram）。不带 Zoom 平台、身份登录、预加载或翻译；已保存的未知平台项不会被打开，不清除磁盘上的旧用户资料。

Signal Desktop 应用逻辑仍为 8.29.0-alpha.1。这是 libsignal 更新，不是将上游整个桌面程序替换成最新版本。0.100.0 → 0.101.2，对齐 Signal-Desktop v8.29.0 正式标签的 package.json。未变更 SQLCipher、消息表、关联设备密钥和其他平台代码。构建时按 project.json 中固定 SHA512 获取官方原生依赖。

scripts/signal-session-probe.cjs 使用临时生成的密钥，验证新联系人首条消息和重新载入会话后的回复；第二个路径参数可指定旧包，以旧版创建、由新版继续。scripts/check-packaged-signal.py 在目标平台使用实际安装内容中的 Electron、ASAR 与协议库执行。真实账号联网发送、确认送达以及已有用户配置升级仍需实机验收。安装包不自动发布。
