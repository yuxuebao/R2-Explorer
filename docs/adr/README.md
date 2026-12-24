# 架构决策记录索引

按编号顺序阅读；状态以各文件头部为准。ADR 0004 第 4 条与 ADR 0005–0007 的 PR 门禁相关内容已于 2026-12-24 废止并删除（见 ADR 0009）；0005–0007 需要查阅时从 git 历史获取。

| 编号 | 标题 |
| --- | --- |
| [0001](0001-develop-single-line-main-snapshot.md) | `develop` 单工作线、`main` 为发布快照 |
| [0002](0002-keep-package-names-isolate-release.md) | 包名不变、隔离发布链 |
| [0003](0003-folder-zip-and-size-report.md) | 目录 ZIP 下载与按需大小统计 |
| [0004](0004-multi-agent-collaboration-contract.md) | 多 Agent 协作契约与经验沉淀闭环（第 4 条 PR 门禁已废止，见 0009） |
| [0008](0008-chat-message-id-and-push-queue.md) | 聊天消息 15 位毫秒时间戳 ID 与推送队列 |
| [0009](0009-remove-agent-pr-gate-assets.md) | 删除 agent PR 门禁资产，仅保留发布加固 |
