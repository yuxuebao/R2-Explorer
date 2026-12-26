# 本仓库的发行定位（Fork 声明）

本仓库是 [G4brym/R2-Explorer](https://github.com/G4brym/R2-Explorer) 的独立发行线（independent
distribution），**不是上游的镜像，也不向上游 npm 包回传**。上游只作为参考实现与安全补丁来源。

## 与上游的关系

| 项目 | 事实 |
| --- | --- |
| 上游 | `git@github.com:G4brym/R2-Explorer.git`，远程名 `upstream` |
| 分叉点 | `develop` 已包含上游 `main` 全部提交，当前领先，无待同步提交（`main` 是发布快照，平时落后于 `develop`） |
| 同步方向 | 单向：`upstream/main` → 本仓库 `develop`，从不反向推送 |
| npm 包 | 上游发布 `r2-explorer`；本仓库**不发布**同名包（见 `.github/workflows/publish.yml` 的仓库守卫） |

## 包名（决定：不改名）

包名继续沿用 `r2-explorer` / `r2-explorer-dashboard`，**只隔离发布链，不改标识**。理由与代价：

- 改名要同步改动 7 处（两个 workspace 包名、根 `package.json` 的 `--filter`、`template/wrangler.toml`
  的 assets 路径、`prepareDeploy.js` 的默认 worker 名、`.changeset/config.json` 的 `ignore`、
  `packages/docs/getting-started/*`），而这些文件恰好位于上游改动最频繁的一档，每次同步都要在此解冲突；
- 改名会让「把共享核心提回上游」的 patch 里夹带纯改名差异，PR 不可直接采纳；
- 现状下 npm 上的 `r2-explorer` 仍是上游的包，本仓库不发布同名包，二者不会互相覆盖。

由此产生的三条使用约束：

1. 不要 `pnpm add r2-explorer` 期望拿到本仓库的代码，那装的是上游包；用本仓库产物只能
   `npm i ./r2-explorer-<version>-fork.<n>.tgz`；
2. 仓库内的 `packages/*` 一律以 workspace 协议互相引用，不依赖 registry 解析；
3. 发布只用 `release:artifact` 或 `v<version>` / `v<version>-fork.<n>` 标签，禁止 `changeset publish`（`publish.yml` 已按仓库名拦截）。

## 发布方式

本仓库的产物是**构建物**，不是 npm 包：

```bash
pnpm build                                   # dashboard + worker
pnpm --filter r2-explorer package            # 产出 r2-explorer-<version>.tgz
```

打 `v*` 标签会触发 `.github/workflows/fork-release.yml`：先校验标签提交位于 `main` 上（否则
直接失败，不产生 Release），再跑 lint、构建、打 tarball 并作为 Actions artifact 上传。该工作流
不执行 `changeset publish`、不写 npm registry。

## 版本语义

发布版本形如 `<upstream-version>-fork.<n>`，例如 `1.2.0-fork.0`，但**仓库内 `packages/worker/package.json`
的 `version` 始终保持上游基线**（当前 `1.2.0`）：

- 上游升到 `1.3.0`，合入后仓库版本随之变为 `1.3.0`，第一个发叉版本是 `v1.3.0-fork.0`；
- 同一基线上的自有修复递增标签：`v1.2.0-fork.1`、`v1.2.0-fork.2`；
- 打包时由 `.github/workflows/fork-release.yml` 从 tag 派生版本写入 `package.json`，只影响该次 CI 的
  checkout，不回写仓库；
- 语义：`1.2.0-fork.n` 与 npm 上的 `1.2.0` **不等价**，禁止互相替换。
- 维护者也可以使用纯 `v<version>` 标签（如 `v1.3.3`）发布；打包版本取标签去掉 `v` 的部分（工作流两种格式均支持）。
- **版本与 Changesets 解耦**：本 fork 从不运行 `changeset version` / `changeset publish`，changeset 文件只作每次推送的变更记录与 `check:changeset` 门禁凭据，不驱动版本号和 CHANGELOG；每次正式发版后将已发布的非空 changeset 归档到 `docs/changeset-archive/` 或删除（详见 `DELIVERY.md`「版本规则」）。

不在仓库里手改该 `version` 字段：workspace 包的版本变更会让 pnpm 判定依赖状态过期，下一次
`pnpm <script>` 会先尝试 `pnpm install`。本机（银河麒麟 V10 SP1）的 install 被安全组件拦截，
会直接以 255 退出，lint / build / test 全部不可用。

## 数据兼容性

R2 桶内的应用数据前缀 `.r2-explorer/`（share 元数据、notes、邮件、`public-space.json`）是
**磁盘上的命名空间，不是包名**，独立发行线不得更改。改前缀会让既有部署的分享链接、笔记、
上传密钥全部失联。

## 同步上游的操作

**仅在收到维护者通知后执行**（无定时任务、无自动同步流水线）：

```bash
git fetch upstream
git switch develop
git merge upstream/main          # 冲突只在 develop 上解
pnpm verify                      # lint + unit + build + e2e，全绿才继续
git push origin develop          # 只推 develop，不碰 main
```

`main` 不参与日常同步。它是一份「已发布快照」，只在维护者明确要求发版时快进（见「维护约定」）。

冲突热点（按上游历史改动频率）：`packages/worker/package.json`、`.github/workflows/*`、
`README.md`、`packages/dashboard/src/appUtils.js`、`files/FileMenu*`、`pages/files/FilesFolderPage.vue`、
`components/main/LeftSidebar.vue`、`packages/worker/src/index.ts`（路由注册表）。

## 上游化优先级

下列改动属通用能力而非本 fork 特有能力，优先以 PR 形式提交上游，被吸收后本地冲突面永久下降：

1. `packages/worker/src/index.ts` 的集中路由注册；
2. `foundation/quota.ts` + `foundation/objectWrite.ts` 的统一写入记账；
3. `modules/buckets/copyObject.ts` / `moveObject.ts` / 文件夹批量操作；
4. `.github/workflows/*` 与 `scripts/verify.sh`。

提交上游的做法（保持 PR 干净，不带 fork 专属内容）。**这是「不开 PR、不推临时远端分支」原则的唯一例外，必须先得到维护者明确授权才执行**；PR 在 GitHub 上合并或关闭后，必须立即删除 `origin` 上的临时远端分支，使 `origin` 平时始终只有 `develop` 与 `main` 两条分支：

```bash
git fetch upstream
git switch -c pr/<topic> upstream/main          # 从上游头开本地分支，不是从 develop
git cherry-pick <commit>                        # 只摘该能力，解掉 public-space 依赖
git diff --stat upstream/main                   # 确认 fork 专属文件未进入
git push origin pr/<topic>                      # 推到自己的 fork（临时远端分支）
# 在 GitHub 上向 G4brym/R2-Explorer 开 PR；合并/关闭后立即清理远端临时分支：
git push origin --delete pr/<topic> && git branch -D pr/<topic>
```

`FORK.md`、`.github/workflows/fork-release.yml`、`release:artifact` 脚本、`packages/worker/package.json`
的 `contributors` 与改向本仓库的 `repository` 字段，都属于 fork 专属改动，**不得**进入上游 PR。

## 维护约定

本仓库由 fork 维护者直接维护（无人审稿的 PR 流程），因此把「什么算可以合入」写成可执行的判据，
而不是依赖记忆：

**单一工作线 `develop`**：所有开发、修复、上游同步都落在 `develop` 上，日常推送到远端也只推
`develop`。不建 `feat/*` 或临时远端分支，不开面向本仓库的 Pull Request；唯一例外是上一节经
维护者明确授权的「向上游贡献补丁」临时 `pr/<topic>` 分支，用完（PR 合并或关闭）即删。

**`main` 是发布快照，不自动跟进**：`develop` 有新提交**不会**自动合并到 `main`。仅当维护者
明确要求「发版 / 出快照」时，才执行一次快进：

```bash
git switch main && git merge --ff-only develop && git push origin main
```

平时 `main` 落后于 `develop` 是正常状态，不是待办。

**合入前验证门**（默认 `verify:quick`，命中 UI/公共空间/聊天/鉴权/权限、配额限流、跨包协议或依赖升级时跑全量
`verify`；`CONTRIBUTING.md` 与 `DELIVERY.md` 与此一致，以 `scripts/verify.sh` 的实际行为为准）：

```bash
pnpm verify:quick           # 日常默认：lint + unit + build
pnpm verify                 # 高风险范围全量：lint + unit + build + e2e + e2e:auth
git status --porcelain      # 提交后必须为空
```

`pnpm hooks:install` 会为本克隆启用 `.githooks/`（commit-msg 校验 Conventional Commits、scope 白名单、小写
subject 和 `Agent:`/`Task:` trailer；pre-push 对 `develop`/`main` 跑 `verify:quick` 与 `check:changeset`）。
钩子只在**已安装且未设 `VERIFY_ON_PUSH=0`** 的本克隆生效，也不是 GitHub 服务端强制（`develop`/`main` 无
required-check ruleset），因此它把门禁前置到本地，但不能替代自觉运行全量 `pnpm verify` 与 CI 结果确认。

**同步上游的节奏**：**按需触发，收到维护者通知才同步**——不设定时任务、不建自动同步流水线，
也不在无人要求时主动 merge 上游。同步与日常推送都只落在 `develop`，不连带更新 `main`。上游安全
补丁同样走这条路径：发现后先报告，得到通知再动手。

**Release 只从 `main` 发出**：`v<upstream-version>-fork.<n>` 标签必须打在 `main` 上，由
`.github/workflows/fork-release.yml` 打包成 artifact 与 Release。发版时先把 `main` 快进到通过
验证门的 `develop` 提交并推送，再在 `main` 的该提交上打标签；`develop` 是开发分支，不在
`develop` 上打发布标签（标签不在 `main` 上时工作流会拒绝）。

**回滚**：代码历史回滚统一用 `git revert <sha>`（生成新提交、保留历史并推 `develop`，验证后推送）；
线上运行版本回滚用 `Deploy`（`ref=<已验证 SHA>`）把部署产物切回历史提交，**不回退 Git 分支历史**。
禁止用 `git push --force` 或 `git push --force-with-lease` 回退远端 `develop`/`main`（`develop`/`main`
当前无 ruleset 阻止强推，此禁令与 `AGENTS.md`、`CONTRIBUTING.md` 一致，必须靠纪律遵守）。

**变更记账**：用户可见的行为/配置/文档站改动写普通 changeset；fork 专属内容（`FORK.md`、
`.github/workflows/fork-release.yml`、`release:artifact` 脚本、包元数据改向本仓库）及纯文档/内部改动
**同样必须随推送附带 `pnpm changeset --empty` 空 changeset**，以满足 `CONTRIBUTING.md`「每次推送
至少包含一个 changeset 文件」和 `pnpm check:changeset` 门禁；空 changeset 只过门禁，不驱动版本号。

**麒麟 V10 SP1 特定主机的环境事实**（仅适用于那台 Linux 主机，**不是通用仓库前提**；当前 Windows 维护工作区 git 为新版、`pnpm` 与 `changeset status` 均可直接运行，切勿把下表限制套到其他机器上）：

| 该麒麟主机的事实 | 影响 |
| --- | --- |
| 该机 git 2.25.1，无 `git diff --no-relative`（2.28+ 才有） | 该机 `changeset status` 退化为文件存在性检查，需人工核对只声明 `r2-explorer`；**CI 也不校验 changeset**，无 CI 兜底（新版 git 机器可直接跑 `pnpm check:changeset`） |
| 该机 `pnpm install` 被安全组件拦截（退出 255） | 不要手改 workspace 包的 `version`（任何机器都遵守），避免触发依赖状态重算导致该机上 lint/build/test 不可用 |
| 该机 glibc 为 2.31，而 workerd 需 ≥ 2.32 | 仅该机上命令需统一走其本地私有脚本 `./scripts/dev-env.sh exec <cmd>`（该脚本未入库，其他机器没有） |
| 该机 `rm` / `os.remove` 被 trash shim 拦在 `/data/.Trash-1000` 权限上 | 仅该机上删未跟踪文件用 `git clean -f -- <显式路径>`（其他机器正常删除即可） |

## 署名与许可

代码基于上游 MIT 许可发布。`packages/worker/package.json` 的 `author`、`LICENSE` 与上游版权
声明必须保留；本 fork 的修改以 `contributors` 字段标注，不替换原作者署名。
