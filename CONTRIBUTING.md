# R2-Explorer 开发协作规范

本文件是团队协作的唯一入口。技术架构与代码地图见 [`AGENTS.md`](AGENTS.md)，版本发布与回滚见 [`DELIVERY.md`](DELIVERY.md)。

## 角色与职责

| 角色 | 职责 |
| --- | --- |
| 维护者（`@yuxuebao`） | 管理 `develop`/`main`、合并 upstream、决定发版、维护 GitHub Secrets/Variables |
| 开发者 | 从 `develop` 开分支、写代码与测试、通过本地门禁、提交变更集 |
| 评审者 | 检查权限边界、R2 分页/subrequest 预算、缓存与鉴权行为、测试覆盖 |

代码归属按目录映射在 [`.github/CODEOWNERS`](.github/CODEOWNERS)；跨包改动需对应归属人知晓。多 Agent 协作契约见 [`AGENTS.md`](AGENTS.md)，踩坑经验库见 [`docs/lessons.md`](docs/lessons.md)，架构决策见 [`docs/adr/`](docs/adr/)；改动涉及未被收录的坑或重要选型时，提交前同步更新这两处。

## 分支模型

| 分支 | 用途 | 写入方式 |
| --- | --- | --- |
| `main` | 发布快照 | 平时**不参与日常集成**；仅维护者要求发版时从 `develop` 快进（`git merge --ff-only develop`），不直接改内容 |
| `develop` | 唯一集成线 / 上游同步基线 | **单人本地开发时测试全绿后直接推送，不再逐次确认**（多 Agent 共享工作区另按协作目录 `AGENTS.md` 的确认门执行）；推送不再连带更新 `main` |
| `feat/*`、`fix/*`、`chore/*`、`docs/*`、`test/*`、`refactor/*`、`ci/*`、`perf/*`、`build/*` | 日常开发分支 | 从 `develop` 切出，完成后并入 `develop`，合并后即删 |

命名格式：`<type>/<scope>-<short-slug>`，例如 `feat/folder-zip-download`、`fix/worker-public-session`；`type` 与下方提交规范的类型列表一致（含 `build`）。

开始前同步基线：

```bash
git switch develop && git pull --ff-only origin develop
git switch -c feat/folder-zip-download
```

## 提交规范

使用 Conventional Commits：

```
<type>(<scope>): <subject>
```

- `type`：`feat`、`fix`、`docs`、`chore`、`test`、`refactor`、`perf`、`build`、`ci`
- `scope`：`worker`、`dashboard`、`docs`、`ci`、`deps`、`public-space`、`folder`
- `subject`：英文小写、祈使语气、不带句末点，例如 `fix(worker): cache public session per caller`

允许例外：合并提交、revert、changesets 自动生成的 `chore: version packages`。`commit-msg` 钩子会校验此格式，但钩子只在执行过 `pnpm hooks:install`（设置 `core.hooksPath=.githooks`）的本地 clone 里生效；没装就没有校验。

## 变更集（Changeset）

- 用户可感知的行为、配置、文档站内容：`pnpm changeset`，写清楚「改了什么 / 对使用者的影响」。
- 纯内部改动（重构、CI、测试、工具）：`pnpm changeset --empty`。
- CI 用 `pnpm changeset status --since=origin/<PR 的目标分支>` 校验；不要手改 `CHANGELOG.md`。
- 本仓库 `baseBranch` 为 `develop`（唯一集成线，`main` 只是发布快照），`r2-explorer-dashboard` 等包在 `.changeset/config.json` 中忽略版本，只有 `r2-explorer` 发包。

## 代码评审

- 以下改动必须开 PR 并评审：发版快照（`main` 快进）、跨 `worker` + `dashboard` 的协议变更、认证/权限模型变更、公共空间配额与限流变更。
- 开 PR 时 `.github/workflows/agent-pr-gate.yml` 自动检查：PR 标题、正文 Markdown 标题行与变更文件路径必须为英文 ASCII（人工与机器人 PR 均校验）；交接单使用四个英文章节 `Summary` / `Verification & Testing` / `Lessons Learned` / `Risks & Handoff`（章节非空、验证项勾选且支持路径联动），并发布交接报告评论；分支命名与已有 ADR 改动只发黄色提示；草稿 PR 跳过门禁，标记 ready for review 后才校验。
- 机器人 PR（作者为 Bot，或 `dependabot/*`、`renovate/*` 分支）跳过分支命名与交接单检查，其余检查（英文规范、changeset、build）照常；因此不需要为 dependabot PR 手工补交接单。
- 语义审查由本地 Coding Agent 按 `docs/skills/pr-review/SKILL.md` 执行（源文件在库内，复制到 `.workbuddy-ai/skills/pr-review/` 即可）。门禁通过后 `handoff-report` 会自动给人工 PR 打 `needs:review` 标签（仅首次通过、新推送或正文摘要变化时重新打标；改标题等摘要不变的 `edited` 事件不会重打）；Agent 回评后用 `gh pr edit <PR> --remove-label needs:review` 移除，PR 合并前不应残留该标签。
- 仓库 ruleset `agent-pr-gate` 对 `develop` 与 `main` 要求 `1. 硬性规则与 PR 模板检查`。为保留 `develop` 直推流程，`RepositoryRole:5`（admin）配置了 always bypass——管理员本人的直推与 PR 合并不会被该 check 拦截；对非 admin 贡献者的 PR 该 check 硬生效。若取消 bypass，则所有改动都必须走 PR 且门禁通过后才能合入。
- 发布 tag 由 ruleset `protect-release-tags` 保护（`refs/tags/v*` 禁止更新/删除，仅 admin 可创建）；`fork-release.yml` 的 `release` job 绑定 GitHub Environment `release`（部署策略仅允许 `v*` 与 `v*-fork.*` tag，无人工审批闸门）。`agent-pr-gate.yml`、`fork-release.yml`、`deploy.yml` 的 Action 固定到 commit SHA，由 Dependabot 的 `github-actions` 生态更新。
- `develop` 上的日常迭代在单人本地开发场景下按上方规则直推，不逐次等待确认（多 Agent 共享工作区另按协作目录 `AGENTS.md` 的确认门执行），但必须满足下方「完成定义」。
- 评审重点：
  - `readonly`、admin、匿名三种身份的行为是否一致；
  - R2 分页遍历、批量写入条数与 Worker 免费版 50 subrequest 限制；
  - 会话/缓存头（`/public/session` 需 `no-store` 与 `Vary: Authorization`）；
  - UI 改动是否有 E2E 覆盖，后端改动是否有集成测试。
- 评审意见用「问题 + 建议改法」格式；作者修完后由评审者确认再合入。

## 测试门禁（本地与 CI 一致）

```bash
pnpm verify        # 全量：lint + unit + build + e2e
pnpm verify:quick  # 快速：lint + unit + build
```

- Worker/R2 改动：补 `packages/worker/tests/integration/` 用例。
- Dashboard 改动：补 `packages/dashboard/tests/unit/` 或组件测试；**任何 UI 改动必须补 E2E**（`packages/dashboard/e2e/`）。
- 公共空间、跨桶搬运、目录操作：至少覆盖 `public-space`、`cross-space`、`folders` 三套 E2E。
- 认证态导航另有 `auth-navigation` E2E（`pnpm test:e2e:auth`），覆盖浏览器缓存 Basic 凭据但 dashboard 没有 session token 的场景。
- CI `.github/workflows/build.yml` 执行同一组四步；`changeset-check.yml` 校验变更集；二者全绿才算可交付。
- 本地 `pnpm check:changeset` 对比 `origin/develop`（没有该 ref 时用 `origin/main`）；git < 2.3x 不支持 `--no-relative`，此时退化为变更集存在性检查，CI 仍做完整校验。

麒麟 V10 SP1 主机首次准备环境：

```bash
scripts/dev-env.sh install     # 幂等，生成 .dev-runtime/env.sh
```

`pnpm verify` 会自动 source `.dev-runtime/env.sh` 并隔离宿主注入的 `NODE_OPTIONS`，不需要手写 `env -u NODE_OPTIONS`。`.dev-runtime/` 与 `scripts/dev-env.sh` 均为本地产物，禁止提交。

## 完成定义（DoD）

- [ ] `pnpm verify` 全绿（lint、worker 单测、dashboard 单测、build、E2E）
- [ ] 新增行为有对应测试，旧行为未被破坏
- [ ] 变更集已生成（`pnpm changeset` 或 `--empty`）
- [ ] 文档同步（`README.md`、`AGENTS.md`、`packages/docs/guides/` 按影响范围）
- [ ] 无凭据、无本地运行时产物进入提交
- [ ] `develop` 更新后已推送远端

## 日常流程速查

```bash
git switch develop && git pull --ff-only origin develop
git switch -c fix/dashboard-public-home
# ... 写代码、补测试 ...
pnpm verify:quick
git add . && git commit -m "fix(dashboard): show HOME on public tab"
pnpm verify                     # 含 E2E
git push origin fix/dashboard-public-home
# 合入 develop 后：测试全绿即 push，不再逐次确认
```

## 提交前可选钩子

```bash
pnpm hooks:install   # 设置 core.hooksPath=.githooks
```

安装后 `commit-msg` 校验提交格式，`pre-push` 在推送 `develop`/`main` 前跑 `pnpm verify:quick`（可用 `VERIFY_ON_PUSH=0` 跳过）。
