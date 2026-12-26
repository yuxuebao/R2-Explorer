# ADR 0004：多 Agent 协作契约与经验沉淀闭环

- 状态：已采纳（2026-12-15）；第 4 条（PR 门禁）已于 2026-12-24 废止（ADR 0005–0007 已删除，见 ADR 0009）
- 相关文件：`AGENTS.md`、`CONTRIBUTING.md`、`.github/copilot-instructions.md`、`docs/lessons.md`（其中 `.github/pull_request_template.md`、`.github/workflows/agent-pr-review.yml` 等 PR 门禁文件已于 2026-12-24 删除，见 ADR 0009）

## 背景

多个 Coding Agent 参与同一仓库时，各自对话记忆无法共享，同一类环境限制与 API 坑会重复踩；架构决策若只存在于对话中，容易被后续 Agent 擅自推翻。

## 决定

1. `AGENTS.md` 为所有 Agent 启动必读的规则总纲；工具专属入口 `.github/copilot-instructions.md` 只做指向，避免多处维护。
2. 根目录 `docs/lessons.md` 按【现象 → 根因 → 解决方案】记录踩坑，要求修复非显而易见 Bug、绕过环境限制或被用户纠正后同步追加。
3. `docs/adr/` 记录重要技术选型与发行策略，未经用户确认不得推翻；本仓库现有 ADR 0001–0003 为历史决策补齐。
4. ~~PR 使用 `.github/pull_request_template.md` 交接；`.github/workflows/agent-pr-review.yml` 在 PR 上执行两层门禁：零成本规则检查（分支命名、ADR 变更告警、交接单完整性），以及配置了 `LLM_API_KEY` 时对照 `AGENTS.md`/`docs/lessons.md` 的 AI Review 评论。~~ **（本条已于 2026-12-24 废止，见 ADR 0009；相关文件均已删除，现行流程不开 PR、直推 `develop`）**

## 后果

- ~~日常直推 `develop` 的流程不变，PR 门禁仅在确有 PR 时生效。~~（PR 门禁已废止）
- ~~未配置 `LLM_API_KEY` 时 AI Review 步骤跳过并告警，不阻断其余检查。~~（已随 ADR 0009 删除失效）
- 文档位于根 `docs/`，被现有工作流 `paths-ignore` 覆盖，纯经验更新（连同 `.changeset/**` 空变更集）不会触发重构建。
