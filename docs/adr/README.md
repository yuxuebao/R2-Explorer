# 架构决策记录索引

按编号顺序阅读；状态以各文件头部为准。给旧 ADR 标注「被 ADR-XXXX 取代」时仍会触发门禁黄色提示（见 ADR 0007），属预期。

| 编号 | 标题 |
| --- | --- |
| [0001](0001-develop-single-line-main-snapshot.md) | `develop` 单工作线、`main` 为发布快照 |
| [0002](0002-keep-package-names-isolate-release.md) | 包名不变、隔离发布链 |
| [0003](0003-folder-zip-and-size-report.md) | 目录 ZIP 下载与按需大小统计 |
| [0004](0004-multi-agent-collaboration-contract.md) | 多 Agent 协作契约与经验沉淀闭环（第 4 条由 0005 取代） |
| [0005](0005-deterministic-agent-pr-gate.md) | PR 门禁改为纯确定性检查（部分由 0006 修订） |
| [0006](0006-gate-bot-draft-and-path-rules.md) | 机器人/草稿 PR 豁免、验证项路径联动与待审标签（部分由 0007 修订） |
| [0007](0007-english-gate-template-and-release-hardening.md) | 门禁英文规范、PR 模板英文标题与发布 tag 加固 |
| [0008](0008-chat-message-id-and-push-queue.md) | 聊天消息 15 位毫秒时间戳 ID 与推送队列 |
