# R2-Explorer 交付流程

协作规范见 [`CONTRIBUTING.md`](CONTRIBUTING.md)（当前口径：单人 + 多 Agent、仅 `main` + `develop`、无 GitHub Issue / PR / feature 分支）。本文描述从需求到上线的完整链路，适用于本 fork 的 `develop` 集成节奏。

## 分支与产物对应

| 阶段 | 分支/动作 | 产物 |
| --- | --- | --- |
| 开发 | `develop`（直接在 `develop` 工作，不开功能分支） | 提交、变更集、测试 |
| 生产部署（手动验证） | `workflow_dispatch` 触发 Deploy（`ref=develop`） | 部署到线上生产 Worker（无独立预发布环境），供部署后冒烟与回滚验证 |
| 发布候选 | `main`（仅在维护者要求发版时从 `develop` 快进） | 可打标签的提交 |
| 正式发布 | 打 `v<version>` 或 `v<upstream-version>-fork.<n>` 标签 | `fork-release.yml` 产 tarball artifact + GitHub Release，**不进 npm** |
| 回退 | Deploy（`ref=<已验证 SHA>`） | Worker 回滚到指定提交 |

本 fork 的三个重要约束（详见 [`FORK.md`](FORK.md)）：

- `.github/workflows/deploy.yml` **只手动触发**，push 到 `main`/`develop` 不会自动覆盖线上 Worker。
- `.github/workflows/publish.yml` 仅在 `G4brym/R2-Explorer` 上游仓库执行；fork 中推送 `main` 会被跳过，npm 上的 `r2-explorer` 永远由上游发布。
- `develop` 是**唯一集成线**：日常开发与上游同步都只推 `develop`，`main` 不自动跟进，平时落后于 `develop` 属正常状态。

## 一次交付的六个步骤

### 1. 需求入账

每个需求或缺陷先写入公共空间 `PROJECT_INFO`（`notes/R2-Explorer.md`）的待办，写明复现步骤、期望行为、影响空间（私有/公共/跨桶），并分配任务号 `T-<MMDD>-<n>`；不建 GitHub Issue。大改动先拆成可独立验证的子任务。多 Agent 共用工作区时，开工前在聊天室发 `[CLAIM]` 认领范围（任务号 + 范围 + 预计时长）。

### 2. 开发与本地验证

直接在 `develop` 上工作（多 Agent 先 `[CLAIM]`），不开分支。完成前执行：

```bash
pnpm verify:quick   # lint + unit + build
pnpm verify         # 再加 E2E，交付前必跑
```

麒麟 V10 SP1 主机用 `scripts/dev-env.sh install` 准备环境，脚本自带 `NODE_OPTIONS` 隔离。

### 3. 集成到 develop

再次跑 `pnpm verify`，生成 changeset（纯文档/内部改动用 `pnpm changeset --empty`）并通过 `pnpm check:changeset`，然后直接 `git push origin develop`（本地用户直接指派的任务在授权范围内不再逐次确认；多 Agent 共用工作区按聊天室 `[CLAIM]` 认领约定串行）。push 后 CI 运行 `Build`（lint、build、单测、打包、E2E）；changeset 由本地 `pnpm check:changeset` 校验（PR 专用的 `changeset-check.yml` 已删除，见 ADR 0009）。

### 4. 生产部署与线上冒烟

本 fork **没有独立预发布 Worker**：手动运行 Deploy 会直接替换线上生产 Worker（`vars.R2EXPLORER_WORKER_NAME` 指向的同一个 Worker）。部署前以本地 `pnpm verify` 与 Build CI 绿灯把关，部署后立即执行下方线上冒烟；若冒烟异常，立即用下方回滚命令把 `ref` 指回上一个已验证的提交 SHA。push 到 `develop`/`main` 不会触发本步骤。

部署与回滚须经本地用户确认（或聊天室确认门中服务端标记 `fromAdmin: true` 的 `admin-*` 新消息按确认门规则确认）；如本地用户已书面预授权可直接回滚并在完成后报告，预授权记入 `PROJECT_INFO`。

在 GitHub Actions 页面手动运行 **Deploy**，或用 CLI：

```bash
gh workflow run deploy.yml -f ref=develop
```

部署使用仓库自身构建（不是 npm 上的旧包），变量来自 `R2EXPLORER_*` 与 `CF_API_TOKEN` Secrets。部署完成后冒烟：

```bash
export WORKER_URL=https://<你的 worker 域名>
export R2_USER=admin R2_PASS=<从密钥管理器读取>

# 1) 认证：有效口令 200，错误口令 401（/api/buckets 本身是 404，需带桶名或文件列表路径）
curl -u "$R2_USER:$R2_PASS" -s -o /dev/null -w "%{http_code}\n" "$WORKER_URL/api/buckets/files?limit=1"
curl -u "$R2_USER:wrong" -s -o /dev/null -w "%{http_code}\n" "$WORKER_URL/api/buckets/files?limit=1"

# 2) 公共空间门禁：匿名读取、聊天均 401，/public/config 只返回最小字段
curl -s -o /dev/null -w "%{http_code}\n" "$WORKER_URL/pub"
curl -s -o /dev/null -w "%{http_code}\n" "$WORKER_URL/chat/channels"
curl -s "$WORKER_URL/public/config"; echo
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H 'content-type: application/json' \
  -d '{"password":"wrong"}' "$WORKER_URL/public/auth"

# 3) 管理员会话：Basic 换取公共空间 Cookie，再访问 /pub 与聊天频道
curl -s -D /tmp/public-headers -c /tmp/public-cookies -o /dev/null \
  -u "$R2_USER:$R2_PASS" -X POST "$WORKER_URL/api/public/session"
grep -i 'set-cookie: r2e_public_session=' /tmp/public-headers
curl -s -b /tmp/public-cookies -o /dev/null -w "%{http_code}\n" "$WORKER_URL/pub"
curl -s -b /tmp/public-cookies -o /dev/null -w "%{http_code}\n" "$WORKER_URL/chat/channels"

# 4) Range 读取：应返回 206 与 content-range
curl -u "$R2_USER:$R2_PASS" -r 0-99 -s -o /dev/null -D - \
  "$WORKER_URL/api/buckets/<bucket>/<base64-key>" | grep -iE 'HTTP/|content-range|content-length'

# 5) 聊天 Durable Object 与生命周期规则（需 CF_API_TOKEN）
wrangler r2 bucket lifecycle list my-public-bucket
```

涉及公共空间或聊天的改动必须额外检查：匿名 `/pub`、`/chat/channels`、`/chat/ws` 返回 401；`/public/config` 未登录只返回 `enabled/authenticated/authRequired`；管理员 `POST /api/public/session` 拿到 `r2e_public_session` Cookie 后 `/pub` 与 `/chat/channels` 为 200，`/chat/ws` 带 Cookie 且同源 `Origin` 握手返回 101；错口令 10 次/10 分钟后 429（读、写、登录、管理共享每 IP 每 isolate 的连续补充计数，不带口令的匿名探测不计数；管理端点仅在设置了自定义口令时才校验并计入，默认口令下直接放行）；部署日志出现 `env.CHAT_ROOM (ChatRoom)` 绑定；公共桶存在 `share/` 前缀的 30 天生命周期规则（`expire-public`）。注意 `share/` 同时包含协作台账 `share/notes/<project>.md` 和聊天附件：连续 30 天未更新的台账会过期，Dashboard「Clear public space」也会无差别删除台账；协作 Agent 须遵守 `cooperation/AGENTS.md` 的「退出前更新台账并备份到 `$LOCAL_WORK_SPACE`」规则，执行 Clear public space 前必须先核对本地备份。

### 5. 发布（默认不发版）

日常只推 `develop`，**`develop` 的更新不会自动合并到 `main`**：

```bash
git fetch origin
git push origin develop        # 唯一常规推送目标
```

仅当维护者明确要求「发版 / 出快照」并经确认后，才把 `main` 快进到 `develop` 当前提交（`main` 快进与在 `main` 上打 tag 均须确认）：

```bash
git switch main && git merge --ff-only develop && git push origin main
```

发布只从 `main` 发出，由标签触发，不走 npm：

```bash
git tag v1.2.0-fork.0          # 在 main 的已发布提交上打标签；版本语义见 FORK.md
git push origin v1.2.0-fork.0  # fork-release.yml：校验在 main → 注入版本 → lint → build → tarball + Release
git switch develop
```

`develop` 是开发分支，不在 `develop` 上打发布标签；`fork-release.yml` 会拒绝不在 `main` 上的标签提交。

`fork-release.yml` 会在该次 CI 的 checkout 里把 tag 版本写入 `packages/worker/package.json`，仓库内的
`version` 保持上游基线不变。本地只想出构建物时用 `pnpm release:artifact`。

若某个改动值得回到上游，按 [`FORK.md`](FORK.md) 的「提交上游的做法」从 `upstream/main` 开分支，不在
fork 内手工 `npm publish`。

### 6. 发布后检查

- [ ] GitHub Release `v<upstream-version>-fork.<n>` 存在，附带的 tarball 与本次提交一致
- [ ] tarball 内 `package/package.json` 的 `version` 等于标签去掉 `v` 的值
- [ ] `template/package.json` 依赖版本与新版本一致（如本次发布涉及模板）
- [ ] `packages/docs/` 中受影响的指南已更新
- [ ] 部署环境冒烟仍通过；如有异常按下方回滚

## 版本规则

由 Changesets 管理，语义沿用 `.changeset/config.json`：

- `patch`：修复缺陷、行为微调、文档错别字
- `minor`：新功能、新接口、新配置项（向后兼容）
- `major`：破坏性变更（权限模型、配置字段删除、API 形状变化）

`r2-explorer` 是唯一的可发布包；dashboard、docs、github-action、dev-worker 不单独发版。

Changeset 在本 fork 的用途是**记录**用户可见改动、驱动 CHANGELOG，而不是驱动 npm 发版：`.changeset/config.json`
的 changelog 指向本仓库，版本号由 `v<upstream-version>-fork.<n>` 标签表达，`packages/worker/package.json`
的 `version` 保持上游基线（见 [`FORK.md`](FORK.md)）。fork 专属改动（`FORK.md`、`fork-release.yml`、
`release:artifact` 脚本、包元数据改向本仓库）同样以 `pnpm changeset --empty` 记录，确保每次推送至少有一个 changeset、`pnpm check:changeset` 始终可执行。

## 回滚

**Worker/部署**：部署工作流支持指定提交，选一个已通过冒烟的 SHA 回退：

```bash
gh workflow run deploy.yml -f ref=<good-commit-sha>
```

回退前须经本地用户确认（已预授权除外）；回退后立即重跑第 4 步冒烟。配置错误（如 `R2EXPLORER_CONFIG`）需恢复上一版 Secret 再部署。

**npm 包**：本 fork 不发布 npm 包，不存在 unpublish 需求。已打出去的 `-fork.<n>` 标签与其 Release 不可变，
用新的 `-fork.<n+1>` 修复，并在 `PROJECT_INFO` 中记录受影响版本。

**develop 上的错误提交**：用 `git revert <sha>` 生成新提交并重新跑门禁；禁止 `push --force` 或改写已推送历史。

## 交付清单（每次发布前逐项确认）

- [ ] 需求/任务已记录在 `PROJECT_INFO`（任务号 `T-<MMDD>-<n>`），验收标准明确
- [ ] `pnpm verify` 全绿，`pnpm check:changeset` 通过，push 后 `Build` CI 绿
- [ ] changeset 已生成（内部/文档为 `--empty`）
- [ ] 提交带 `Agent:`/`Task:` trailer，已发 `[RESULT]`，`PROJECT_INFO` 已更新
- [ ] 生产 Worker 部署完成，认证 / 公共空间门禁 / 聊天 / Range 冒烟通过
- [ ] 权限相关改动覆盖未登录访客 / 口令成员 / 管理员 / readonly 四种情形
- [ ] 部署日志出现 `CHAT_ROOM` 绑定，公共桶 `share/` 生命周期规则存在
- [ ] 文档与模板版本同步
- [ ] 回滚 SHA 已记录，可随时 `deploy.yml -f ref=<sha>`
