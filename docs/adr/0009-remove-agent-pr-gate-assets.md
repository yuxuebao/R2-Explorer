# ADR 0009：删除 agent PR 门禁资产，仅保留发布加固

- 状态：已采纳（2026-12-24；2026-12-26 澄清第 2 条废止范围表述，不改变原决定）
- 废止：ADR 0004 第 4 条，以及 ADR 0005、0006、0007 中与 PR 门禁相关的全部决定（三份 ADR 全文已删除，需要查阅时见 git 历史）
- 保留：ADR 0007 第 6 条与 2026-12-24 修订中的发布加固内容
- 相关文件：`AGENTS.md`、`CONTRIBUTING.md`、`DELIVERY.md`、`docs/lessons.md`、`docs/adr/README.md`、`.github/workflows/fork-release.yml`、`.github/workflows/deploy.yml`、`.github/workflows/build.yml`

## 背景

2026-12-24 起日常口径为单人 + 多 Agent、仅 `main` + `develop`、无 GitHub Issue / Pull Request / feature 分支（见 `CONTRIBUTING.md`、`AGENTS.md`）。同日维护者删除了 ruleset `agent-pr-gate`，`develop`/`main` 不再有任何 required check 或分支保护。PR 专用工作流、PR 模板、归属文件与审查技能在无 PR 流程下休眠，文档仍引用已删除的规则集与文件；维护者指示清理全部 agent PR 相关资产。

## 决定

1. 删除 PR 门禁资产：`.github/workflows/agent-pr-gate.yml`、`.github/workflows/changeset-check.yml`、`.github/pull_request_template.md`、`.github/CODEOWNERS`、`docs/skills/pr-review/SKILL.md`（空目录一并移除），以及门禁 ADR 0005–0007；编号不再复用，历史内容从 git 历史查阅。
2. 废止 ADR 0004 第 4 条及 ADR 0005–0007 **中与 PR 门禁相关的决定**（保留 ADR 0007 第 6 条与 2026-12-24 修订中的发布加固内容，见下条）；`docs/lessons.md` 中只与 PR 门禁相关的条目一并删除（「工作流路径忽略」条目改为只提 `build.yml`）。
3. 保留仍有效的发布加固：ruleset `protect-release-tags`（`refs/tags/v*` 的 creation/update/deletion，admin bypass）；GitHub Environment `release`（仅允许 `v*` 与 `v*-fork.*` tag，2026-12-24 起取消 Required reviewers）；`fork-release.yml` 的 `release` job 绑定该 environment 且校验 tag 提交位于 `origin/main`；`fork-release.yml`、`deploy.yml`、`publish.yml` 的 Action 固定到 commit SHA，由 Dependabot 的 `github-actions` 生态每周更新（2026-12-25 补充：`upload-artifact` 统一到 v7）。因 ADR 0007 原文件已删除，保留的发布加固范围即本条正文列出的上述清单（原文可从 git 历史查阅）。
4. changeset 要求不变：每次推送 `develop` 仍至少包含一个 changeset 并通过本地 `pnpm check:changeset`；只删除 `pull_request` 触发的 `changeset-check.yml`。
5. `AGENTS.md`、`CONTRIBUTING.md`、`DELIVERY.md`、`docs/adr/README.md`、`docs/adr/0004-multi-agent-collaboration-contract.md`、`docs/lessons.md` 中的引用同步更新。
6. `build.yml` 保留 `pull_request` 触发，供 Dependabot 等外部 PR 使用；不影响日常直推 `develop` 的 `push` 触发。

## 后果

- 仓库不再包含 PR 门禁工作流、PR 模板、`CODEOWNERS` 或 PR 语义审查技能；`develop`/`main` 无强制分支约束，禁止 `push --force` 与删分支仅靠 `AGENTS.md` 约定。
- 语义审查仍可由维护者指定第二 Agent 在聊天室执行（见 `CONTRIBUTING.md`「代码评审（无 PR 流程）」），不再有 `needs:review` 标签与交接单机制。
- 如需恢复 PR 路线，由维护者重新创建对应工作流、模板、审查技能与 ADR，并决定是否恢复 `agent-pr-gate` ruleset。
