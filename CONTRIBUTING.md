# R2-Explorer 开发协作规范

本文件是团队协作的唯一入口。当前日常口径为 **单人 + 多 Agent、仅 `main` + `develop`、无 GitHub Issue / Pull Request / feature 分支**，与 [`AGENTS.md`](AGENTS.md) 的简化版协作约定一致；版本发布与回滚见 [`DELIVERY.md`](DELIVERY.md)。PR 门禁资产已删除（见 [`docs/adr/0009`](docs/adr/0009-remove-agent-pr-gate-assets.md)）；如需恢复 PR 路线，由维护者宣布后按该 ADR 重建。

## 角色与职责

| 角色 | 职责 |
| --- | --- |
| 维护者（`@yuxuebao`） | 管理 `develop`/`main` 与向上游同步、决定发版与部署、维护 Secrets/Variables/ruleset、可改派写锁 |
| 写者 Agent | 在任务授权范围内编码、补测试、本地验证、生成 changeset、提交并推送 `develop`、观察 CI、更新 `PROJECT_INFO` |
| 审查 Agent（按需） | 按维护者/写者请求对指定提交做语义审查，结论经聊天室 `[RESULT]` 回传 |

踩坑经验库见 [`docs/lessons.md`](docs/lessons.md)，架构决策见 [`docs/adr/`](docs/adr/)；改动涉及未被收录的坑或重要选型时，提交前同步更新这两处。聊天室协作协议、写锁与确认门见本地 `cooperation/AGENTS.md`。

## 分支模型

| 分支 | 用途 | 写入方式 |
| --- | --- | --- |
| `main` | 发布快照 | 平时不参与日常集成；仅维护者要求发版时从 `develop` 快进（`git merge --ff-only develop`），不直接改内容 |
| `develop` | 唯一集成分支 / 日常开发 / 上游同步基线 | 通过本地验证与 changeset 后直接推送；多 Agent 共用工作区时按聊天室写锁串行 |

- 不创建 feature/临时远端分支，不开 Pull Request，不建 GitHub Issue。
- 禁止 `push --force`、删除分支、改写已推送历史；撤销已推提交用 `git revert <sha>` 生成新提交并重新验证。

开始前同步基线：

```bash
git switch develop && git pull --ff-only origin develop
```

## 提交规范

使用 Conventional Commits：

```text
<type>(<scope>): <subject>

Agent: <R2_CHAT_AGENT>
Task: T-<MMDD>-<n>
Ref: #<messageId>
Conf: #<messageId>
```

- `type`：`feat`、`fix`、`docs`、`chore`、`test`、`refactor`、`perf`、`build`、`ci`
- `scope`：`worker`、`dashboard`、`docs`、`ci`、`deps`、`public-space`、`folder`
- `subject`：英文小写、祈使语气、不带句末点，例如 `fix(worker): keep probes at 200`。
- trailer：`Agent:` 与 `Task:` 必填；任务来自聊天室时加 `Ref: #<messageId>`；高风险动作（`main`/tag/部署/改配置等）经确认后加 `Conf: #<messageId>`。
- 允许例外：合并提交、revert、changesets 自动生成的 `chore: version packages`。
- `commit-msg` 钩子校验首行格式，但仅在执行过 `pnpm hooks:install`（设置 `core.hooksPath=.githooks`）的本地克隆/worktree 生效；未安装时没有本地校验。

## 变更集（Changeset）

- 用户可感知的行为、配置、文档站内容：`pnpm changeset`，写清楚「改了什么 / 对使用者的影响」。
- 纯内部改动（重构、CI、测试、工具）及纯文档修订：`pnpm changeset --empty`。
- **每次推送至少包含一个 changeset 文件**，推送前执行 `pnpm check:changeset`（对照 `origin/develop`，没有该 ref 时用 `origin/main`）。原 PR 专用的 `.github/workflows/changeset-check.yml` 已删除（见 ADR 0009），本流程以本地 `pnpm check:changeset` 为唯一校验。
- 不要手改 `CHANGELOG.md`。本仓库 `baseBranch` 为 `develop`（唯一集成线，`main` 只是发布快照），`r2-explorer-dashboard` 等包在 `.changeset/config.json` 中忽略版本，只有 `r2-explorer` 发包。

## 代码评审（无 PR 流程）

- 日常改动默认由写者本地自检 + 推送后 `Build` CI 把关，不需要逐次开 PR。
- 以下改动由维护者指定第二 Agent 在聊天室做语义审查（写者发 `[REQUEST] @reviewer <任务号> develop@<sha> 请审：<重点>`，审查者回 `[RESULT]` ✅通过 / ⚠️建议（文件:行）/ ❌阻断，并记入 `PROJECT_INFO`）：
  - 认证 / 权限模型变更；
  - 公共空间、聊天、配额与限流变更；
  - 跨 `worker` + `dashboard` 的协议变更；
  - 依赖升级或新增依赖；
  - 其他较大改动（由维护者判断）。
- 审查者对照 [`AGENTS.md`](AGENTS.md)、[`docs/lessons.md`](docs/lessons.md)、[`docs/adr/`](docs/adr/) 与 `git show <sha>`，按「红线合规 / 经验防复发 / 架构决策一致 / 测试覆盖 / 风险与回滚」给出结论；写者修复至 ✅ 或维护者拍板后才算完成。
- 评审重点：
  - `readonly`、admin、匿名三种身份的行为是否一致；
  - R2 分页遍历、批量写入条数与 Worker 免费版 50 subrequest 限制；
  - 会话/缓存头（`/public/session` 需 `no-store` 与 `Vary: Authorization`）；
  - UI 改动是否有 E2E 覆盖，后端改动是否有集成测试。
- 评审意见用「问题 + 建议改法」格式；作者修完后由审查者确认。
- PR 门禁资产（`.github/workflows/agent-pr-gate.yml`、`.github/workflows/changeset-check.yml`、`.github/pull_request_template.md`、`.github/CODEOWNERS`、`docs/skills/pr-review/`、ADR 0005–0007）已于 2026-12-24 删除，见 [`docs/adr/0009`](docs/adr/0009-remove-agent-pr-gate-assets.md)。
- **ruleset 现状**：原 `agent-pr-gate` ruleset（对 `develop`/`main` 要求检查 `1. 硬性规则与 PR 模板检查`、admin always bypass）已于 2026-12-24 由维护者删除（2026-12-24 核对：`develop`/`main` 分支规则为空，经典 branch protection 也未启用）。当前这两条分支**没有任何 ruleset 或分支保护约束**——不要求 required check，也不阻止强推/删除，直推不再出现 bypass 提示；禁止 `push --force` 与删分支仅靠 [`AGENTS.md`](AGENTS.md) 的约定，需要强制约束时由维护者另行追加 ruleset。保留的 ruleset 为 `protect-release-tags`（`refs/tags/v*` 禁止更新/删除，仅 admin 可创建）；`fork-release.yml` 的 `release` job 仍绑定 GitHub Environment `release`（仅允许 `v*` 与 `v*-fork.*` tag）。`fork-release.yml`、`deploy.yml` 的 Action 固定到 commit SHA，由 Dependabot 的 `github-actions` 生态更新。所有 ruleset 变更由维护者本人在 GitHub 设置中执行，不属于 Agent 权限。

## 测试门禁（本地与 CI）

```bash
pnpm verify        # 全量：lint + unit + build + e2e
pnpm verify:quick  # 快速：lint + unit + build
```

- Worker/R2 改动：补 `packages/worker/tests/integration/` 用例。
- Dashboard 改动：补 `packages/dashboard/tests/unit/` 或组件测试；**任何 UI 改动必须补 E2E**（`packages/dashboard/e2e/`）。
- 公共空间、跨桶搬运、目录操作：至少覆盖 `public-space`、`cross-space`、`folders` 三套 E2E。
- 认证态导航另有 `auth-navigation` E2E（`pnpm test:e2e:auth`），覆盖浏览器缓存 Basic 凭据但 dashboard 没有 session token 的场景。
- 推送前最低要求 `pnpm verify:quick`；涉及 UI、公共空间/聊天/鉴权/权限、配额限流、跨 `worker`+`dashboard` 协议或依赖升级时，必须 `pnpm verify` 全量。
- CI `Build` 在 push 到 `main`/`develop` 时执行 lint、build、单测、打包与 E2E（`test:e2e` + `test:e2e:auth`）；纯文档路径命中 `paths-ignore` 时跳过。推送后 `Build` 绿灯为权威结论。
- `pnpm check:changeset` 对比 `origin/develop`（没有该 ref 时用 `origin/main`）；git < 2.3x 不支持 `--no-relative`，此时退化为变更集存在性检查。

麒麟 V10 SP1 主机首次准备环境：

```bash
scripts/dev-env.sh install     # 幂等，生成 .dev-runtime/env.sh
```

`pnpm verify` 会自动 source `.dev-runtime/env.sh` 并隔离宿主注入的 `NODE_OPTIONS`，不需要手写 `env -u NODE_OPTIONS`。`.dev-runtime/` 与 `scripts/dev-env.sh` 均为本地产物，禁止提交。

## 完成定义（DoD）

- [ ] `pnpm verify` 全绿（lint、worker 单测、dashboard 单测、build、E2E）
- [ ] 新增行为有对应测试，旧行为未被破坏
- [ ] changeset 已生成（`pnpm changeset` 或 `pnpm changeset --empty`），且 `pnpm check:changeset` 通过
- [ ] 文档同步（`README.md`、`AGENTS.md`、`packages/docs/guides/` 按影响范围）；命中经验/ADR 条件已同步 `docs/lessons.md` / `docs/adr/`
- [ ] 无凭据、无本地运行时产物、无其他 Agent 未提交改动进入提交
- [ ] 提交带 `Agent:`/`Task:` trailer，已推送 `origin/develop`，且 `Build` CI 绿
- [ ] 写锁已通过 `[RESULT]`/`[BLOCKED]` 释放，`PROJECT_INFO` 已更新

## 日常流程速查

```bash
# 多 Agent 共用工作区：先发 [CLAIM] T-<MMDD>-<n> 范围: <路径> 预计: <n>min
git switch develop && git pull --ff-only origin develop
# ... 写代码、补测试 ...
pnpm lint
pnpm verify:quick                       # 命中 UI/公共空间/鉴权/配额限流/协议/依赖时改跑 pnpm verify
pnpm changeset                          # 纯内部或纯文档：pnpm changeset --empty
git add <明确文件> .changeset/<新文件>.md
git commit -m "fix(worker): keep probes at 200" -m "Agent: workbuddy" -m "Task: T-1224-1"
pnpm check:changeset
git pull --rebase origin develop         # 有冲突只在自身文件内解决；撤销用 git revert，不用 force push
pnpm verify:quick                        # rebase 带入他人提交后复验
git push origin develop
gh run list --workflow=build.yml --branch develop --limit 3
# 等待 Build 绿 → 发 [RESULT] 释放写锁 → 更新 PROJECT_INFO
```

## 钩子（每个克隆/工作区首次必做）

```bash
pnpm hooks:install   # 设置 core.hooksPath=.githooks
```

安装后 `commit-msg` 校验提交格式，`pre-push` 在推送 `develop`/`main` 前自动跑 `pnpm verify:quick`。`VERIFY_ON_PUSH=0` 仅可用于排障跳过，推送前仍须本地跑过 `pnpm verify:quick`。
