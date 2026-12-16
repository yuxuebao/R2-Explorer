# ADR 0005：PR 门禁改为纯确定性检查，语义 Review 回归本地 Coding Agent

- 状态：已采纳（2026-12-15）；第 2 条的机器人豁免与第 4 条的待审标签由 ADR 0006 修订，英文规范与模板英文标题由 ADR 0007 补齐
- 取代：ADR 0004 第 4 条（PR 门禁采用 LLM Review 的部分）
- 相关文件：`.github/workflows/agent-pr-gate.yml`、`AGENTS.md`、`CONTRIBUTING.md`、`.github/pull_request_template.md`、`.github/copilot-instructions.md`、`docs/skills/pr-review/SKILL.md`、`docs/lessons.md`

## 背景

ADR 0004 第 4 条在 `.github/workflows/agent-pr-review.yml` 中配置了 LLM 语义 Review：读取 `secrets.LLM_API_KEY`、`vars.LLM_BASE_URL`、`vars.LLM_MODEL`，把 `AGENTS.md`、经验库、ADR、PR 正文与最多 35KB 的 diff 发送到第三方大模型接口。仓库实际只配置了 Cloudflare 部署相关的 Secrets/Variables，没有 `LLM_API_KEY`，`ai-code-review` job 每次都在「未配置 Secrets: LLM_API_KEY，跳过 AI 语义 Review」的告警中跳过，实际生效的只有第一层规则检查。该工作流还存在顶层授予 `pull-requests: write`、checkout 未设 `persist-credentials: false`、每次推送新建评论、按作者身份豁免 `dependabot/*`、分支命名不合规直接阻断合并等问题。

## 决定

1. 删除 `agent-pr-review.yml`，新增 `.github/workflows/agent-pr-gate.yml`：只做确定性检查，不配置也不读取任何 `LLM_*` Secrets/Variables，不向第三方发送仓库内容。
2. 门禁分两层：`1. 硬性规则与 PR 模板检查` 对 PR 交接单必备章节与「验证」勾选做红灯拦截，对分支命名、已有 ADR 的修改/删除/重命名只发黄色提示，不按作者身份豁免；`2. 变更摘要与 Coding Agent 交接提示` 用带隐藏标记的单一评论原地 upsert，fork PR 写评论失败时降级到 Actions Job Summary。
3. 权限最小化：顶层 `contents: read`，仅 `handoff-report` 申请 `pull-requests: write`；所有 checkout 设 `persist-credentials: false`；两个 job 设 `timeout-minutes: 10`；只使用 `pull_request` 事件。
4. 语义级 Review 由本地 Coding Agent 按 `docs/skills/pr-review/SKILL.md` 执行：技能源文件入库，本机复制到技能目录（技能目录不入库）。
5. `AGENTS.md`、`.github/copilot-instructions.md`（只保留一句指向 `AGENTS.md`）、`.github/pull_request_template.md`（「验证」段补「不适用」选项）同步更新；`CLAUDE.md` 仅一行 `@AGENTS.md`。

## 后果

- 仓库不需要 `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL`，PR 门禁零外部依赖、零密钥。
- 门禁只对 PR 生效，`develop` 日常直推流程不变；要真正拦截合并，需在仓库 ruleset 中把 `1. 硬性规则与 PR 模板检查` 设为 required check。
- 语义审查质量取决于本地 Coding Agent 是否按技能执行；PR 下的交接报告提供变更统计与审查指引。
