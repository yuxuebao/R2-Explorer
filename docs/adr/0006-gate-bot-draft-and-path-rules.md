# ADR 0006：门禁对机器人/草稿 PR 的豁免、验证项路径联动与待审标签

- 状态：已采纳（2026-12-15）；第 3 条交接单检查与第 5 条待审标签由 ADR 0007 增补
- 修订：ADR 0005 第 2 条（原「不按作者身份豁免」的机器人部分）与第 4 条（补充待审标签）
- 相关文件：`.github/workflows/agent-pr-gate.yml`、`AGENTS.md`、`CONTRIBUTING.md`、`docs/skills/pr-review/SKILL.md`、`docs/lessons.md`

## 背景

ADR 0005 落地后实测发现四处与人工/机器人兼容性相关的问题：dependabot 每周生成的 PR 分支名不合约定且正文为英文自动文案，按统一规则必然红灯，只能由维护者手工 `gh pr edit` 补中文模板；草稿 PR 在 `opened`/`synchronize` 时即运行门禁，产生失败噪音；交接单只校验章节存在与任一 `- [x]`，空章节与乱勾「不适用」都能通过；语义 Review 缺少可观察的落点（门禁绿不等于审过）。

## 决定

1. **机器人 PR 豁免**：`author.type == "Bot"` 或源分支以 `dependabot/`、`renovate/` 开头时，跳过分支命名提示与交接单章节/验证项检查；changeset、build 等其余检查照常。`handoff-report` 仍发布交接报告并注明已跳过，但不打 `needs:review` 标签。
2. **草稿 PR 跳过**：`rule-gatekeeper` 与 `handoff-report` 仅在 `!github.event.pull_request.draft` 时运行；触发事件增加 `ready_for_review`，草稿转为可评审后重新校验。
3. **交接单更严格**：必需章节去掉 HTML 注释与空白后必须非空；标题匹配支持中英文别名（如 `Summary`、`Verification`、`Lessons`）；勾选「不适用」时必须在「验证」章节下方写出至少 8 个字符的依据；改动命中 `packages/dashboard/**` 需勾选 E2E 项或「不适用」，命中 `packages/worker/**` 需勾选测试项或「不适用」。
4. **分支命名仍为黄色提示**：仅对人类 PR 生效，正则补上 `build/` 与 `CONTRIBUTING.md` 的提交类型列表对齐。
5. **待审标签**：`handoff-report` 对门禁通过的人工 PR 自动打 `needs:review`（仓库已创建同名标签，权限 `issues: write`）；门禁失败时移除残留标签；本地 Coding Agent 按 `docs/skills/pr-review/SKILL.md` 回评后执行 `gh pr edit <PR> --remove-label needs:review`。
6. **正文摘要**：交接评论记录 PR 正文 SHA-256 前 12 位，正文被改写后摘要变化，审查意见需对应当前摘要。

## 后果

- dependabot/renovate PR 不再需要人工补交接单；人类 PR 的交接单不能再以空章节或空洞的「不适用」蒙混。
- `needs:review` 标签成为语义审查的可观察状态；合并前残留标签即视为未审查。
- 草稿阶段的推送不再产生门禁红叉与评论，转为 ready for review 后才校验。
- 管理员仍通过 ruleset 的 `RepositoryRole:5` bypass 保留 `develop` 直推（已在 `CONTRIBUTING.md` 写明）。
