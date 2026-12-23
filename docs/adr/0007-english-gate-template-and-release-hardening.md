# ADR 0007：门禁补齐英文规范、PR 模板切换英文标题与发布 tag 加固

- 状态：已采纳（2026-12-16）
- 修订（2026-12-24）：发布审批闸门取消——GitHub Environment `release` 移除 Required reviewers，保留部署策略（tag `v*`、`v*-fork.*`）；见文末「修订记录」
- 修订：ADR 0005 第 2 条（PR 交接单模板与语言校验）、ADR 0006 第 3 条（交接单检查规则）与第 5 条（`needs:review` 重打条件）
- 相关文件：`.github/pull_request_template.md`、`.github/workflows/agent-pr-gate.yml`、`.github/workflows/fork-release.yml`、`.github/workflows/deploy.yml`、`AGENTS.md`、`CONTRIBUTING.md`、`docs/skills/pr-review/SKILL.md`

## 背景

对照《GitHub Actions 工作流》审查 develop 最新提交后发现五处偏差：

1. 文档要求 PR 标题、正文 Markdown 标题行与变更文件路径必须为英文（ASCII），但门禁未做任何校验，PR 模板仍是中文标题，PR #4 即中文标题通过。
2. `git diff --name-only` 未设置 `core.quotepath=false`，中文路径被输出为带引号的转义串，`startsWith('packages/worker/')` 等路径联动判定会被静默绕过。
3. `handoff-report` 在任意已通过的 `edited` 事件都会重新打 `needs:review`，语义审查移除标签后仅改标题也会被拉回队列。
4. `docs/skills/pr-review/SKILL.md` 要求报告写在仓库外临时文件，命令却使用仓库根目录的 `review.md`，容易误提交。
5. 仓库没有 `refs/tags/v*` ruleset，`fork-release.yml` 持有 `contents: write` 且运行在默认环境；写令牌工作流仍使用浮动 Action 主版本标签。

## 决定

1. **英文规范强制**：`rule-gatekeeper` 在 Bot PR 早返回之前校验 PR 标题、PR 正文所有 Markdown 标题行（忽略代码块内 `#` 行）与变更文件路径均为 `[\x20-\x7E]`；不合规红灯，Bot PR 同样校验。
2. **PR 模板英文标题**：`.github/pull_request_template.md` 改为 `Summary` / `Verification & Testing` / `Lessons Learned` / `Risks & Handoff` 四段英文标题（正文内容仍可用中文），`sectionSpecs` 只接受英文别名；验证项接受 `N/A` / `not applicable` / `不适用`，路径联动判定沿用 `packages/worker/**` 需勾选测试项、`packages/dashboard/**` 需勾选 E2E 或 `N/A` 并附依据。
3. **保留 UTF-8 路径**：所有 `git diff` 均加 `-c core.quotepath=false`，使路径联动与非 ASCII 文件名校验使用真实路径。
4. **`needs:review` 防重打**：从已有交接评论读取正文摘要与通过状态；`edited` 事件仅在正文摘要变化或此前未通过时重新打标，新推送/重新打开等事件保持原行为。
5. **临时报告路径**：技能与交接评论统一使用 `/tmp/review_<PR>.md`（或 `"${TMPDIR:-/tmp}/review_<PR>.md"`），不落仓库目录。
6. **发布加固**：新增 tag ruleset `protect-release-tags`（`refs/tags/v*` 的 creation/update/deletion，管理员 `RepositoryRole:5` always bypass）；创建 GitHub Environment `release`（仅允许 `v*-fork.*` tag、需维护者审批）并让 `fork-release.yml` 的 `release` job 使用；`persist-credentials: false`；`agent-pr-gate.yml`、`fork-release.yml`、`deploy.yml` 的 Action 固定到完整 commit SHA（Dependabot `github-actions` 每周更新）。

## 后果

- 中文标题的 PR 会红灯，需使用英文 PR 标题与英文章节标题；正文仍可中文书写。
- 非 ASCII 文件名在门禁中直接红灯，不再有路径联动绕过的可能。
- 审查完成的 PR 仅修改标题/错别字不会被重新打回 `needs:review`；修改正文（摘要变化）或推送新提交会重新进入待审队列。
- 发布需维护者在 `release` 环境审批；非管理员无法创建/移动/删除发布 tag。
- `docs/adr/README.md` 作为可选索引不触发 ADR 变更告警。

## 修订记录

- **2026-12-24**：GitHub Environment `release` 移除 Required reviewers（不再需要维护者审批），保留部署策略（仅允许 tag `v*` 与 `v*-fork.*`）；`fork-release.yml` 仍校验 tag 提交位于 `origin/main`。上方第 6 条与「后果」中「需维护者审批」不再生效；发布 tag 仍由 ruleset `protect-release-tags` 限制为仅 admin 可创建/更新/删除。
