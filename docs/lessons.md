# 项目踩坑与经验库 (Lessons Learned)

> 本文件由维护者与各 Coding Agent 共同维护。新增条目按【现象 → 根因 → 解决方案】精简记录，每条不超过 5 行；提交代码或 PR 前若遇到下列未收录的坑，请直接追加。

## 环境与本机工具链

### [2026-12-09] 银河麒麟 V10 SP1 上 `pnpm install` 被拦截
- **现象**: `pnpm install` 静默退出 255，随后 lint/build/test 全部不可用。
- **根因**: 集群安全组件拦截 install；手改 workspace 包 `version` 会让 pnpm 判定依赖状态过期，下次任何 `pnpm <script>` 都会先尝试 install。
- **解决方案**: 不手改 `packages/*/package.json` 的 `version`（fork 发布版本由 `fork-release.yml` 在 CI 注入），统一走 `./scripts/dev-env.sh exec <cmd>`。

### [2026-12-09] workerd 需要 glibc ≥ 2.32
- **现象**: 本机 glibc 2.31 直接跑 vitest/workerd 报 GLIBC 版本缺失。
- **根因**: workerd 二进制基于更新的 glibc 构建。
- **解决方案**: 用 `scripts/dev-env.sh` 提供的自带运行时与启动器执行所有命令；`.dev-runtime/` 与脚本本身不进版本库。

### [2026-12-09] 本机 git 2.25.1 不支持 `git diff --no-relative`
- **现象**: `pnpm changeset status` 报参考不存在，变更集校验失败。
- **根因**: `--no-relative` 在 git 2.28+ 才有，旧 git 将参数当 ref 解析。
- **解决方案**: 本机旧 git 下 `scripts/verify.sh` 退化为变更集文件存在性检查，不校验包名，需人工确认只声明 `r2-explorer`；CI 使用新版 git 做完整校验。

### [2026-12-09] `rm` / `os.remove` 被 trash shim 拦截
- **现象**: 删除未跟踪文件时抛 `PermissionDenied`（`/data/.Trash-1000`）。
- **根因**: 主机 trash shim 接管删除操作且目标目录不可写。
- **解决方案**: 删未跟踪文件统一用 `git clean -f -- <显式路径>`，不用 `rm -rf`。

### [2026-12-09] 工作流路径忽略与根 `docs/`
- **现象**: 仅修改 `docs/**`、`README.md` 的 PR 不会触发 build/changeset 工作流。
- **根因**: `.github/workflows/build.yml` 与 `changeset-check.yml` 的 `paths-ignore` 已包含 `docs/**`。
- **解决方案**: 把经验库与 ADR 放在根 `docs/` 下即可免于触发重构建；改动 CI/代码时仍须附空 changeset。

### [2026-12-15] GitHub Actions 默认 bash 开启 pipefail
- **现象**: `git diff ... | head -c 35000` 在 diff 超过 35 KB 时步骤退出 141，后续 AI Review 不执行。
- **根因**: Actions 默认 `bash -e -o pipefail`，`head` 提前关闭管道使 `git diff` 收到 SIGPIPE。
- **解决方案**: 先把完整输出重定向到文件，再对文件执行 `head -c` 截断，避免管道 SIGPIPE。

## Worker 与 API

### [2026-12-24] 聊天消息 1ms 槽位要用分配时间生成 ID 与 createdAt
- **现象**: 方案 B 下消息排队等待到分配的推送毫秒；若用定时器唤醒时的 `Date.now()` 生成 ID，定时器合并会让相邻消息落到同一毫秒并撞 `UNIQUE(id)`。
- **根因**: Durable Object 的 `setTimeout` 精度有限，实际唤醒时间不等于分配的槽位时间。
- **解决方案**: 在同步分配段按 `max(now, lastSlotMs + 1)` 预约槽位，ID 与 `created_at` 都取该 `slotMs`；定时器只负责触发发布，不参与时间戳计算。

### [2026-12-14] 字面量路由必须注册在 `:key` 对象路由之前
- **现象**: `GET /api/buckets/:bucket/zip`、`/folder-sizes` 被对象路由的 `:key` 捕获，返回 404 或把 `zip` 当文件名。
- **根因**: Hono 按注册顺序匹配，`:key` 会命中任意单段路径。
- **解决方案**: 集合类字面量路由（`shares`、`zip`、`folder-sizes` 等）统一注册在对象路由之前，并在 `AGENTS.md` 路由表登记。

### [2026-12-14] 空 query 参数 `?prefix=` 在 Zod 中被解析成 `null`
- **现象**: dashboard 根目录请求 `?prefix=` 时 `z.string().optional()` 校验失败返回 400，前端静默失败。
- **根因**: 空查询值被 chanfana/查询解析器视为 `null`，不是 `undefined`。
- **解决方案**: 可空查询参数用 `z.string().nullable().optional()`；集成测试要发送与前端完全一致的形状（含空值），不要省略参数。

### [2026-12-19] Chanfana 文档路由被 SPA fallback 吞掉
- **现象**: 线上 `/openapi.json`、`/docs` 返回 dashboard HTML 而非 JSON/Swagger UI；本地单测直接调 `app.fetch` 却正常。
- **根因**: 这些路由不在 Workers Assets 的 `run_worker_first` 白名单里，请求先被 `not_found_handling = "single-page-application"` 回退成首页。
- **解决方案**: 在所有 `wrangler*.toml` 与 `prepareDeploy.js` 的 `run_worker_first` 补 `/openapi.json`、`/openapi.yaml`、`/docs`、`/redocs`；用 `wrangler dev` 实测返回类型确认。

### [2026-12-14] 目录 ZIP 与目录大小必须复用同一遍历器并设预算
- **现象**: 目录视图只拿到 `CommonPrefixes` 前缀，没有 size；若每次视图都遍历子树会按 `1+ceil(N/1000)` 次 Class A 消耗 R2 额度。
- **根因**: R2 delimited list 不返回子目录元数据；免费版 Worker 仅 50 subrequest/请求。
- **解决方案**: 共用 `foundation/folderWalk.ts`；ZIP 限制 1000 条 / 1 GB；目录大小仅在点击 Size 排序时查询，页预算 5 页、结果缓存 60s、超出标 `partial` 显示下界。

## Dashboard 与测试

### [2026-12-14] Quasar QTable 本地排序不会触发 `request` 事件
- **现象**: 点击 Size 表头只会本地排序，无法挂载"排序时才统计目录大小"的逻辑。
- **根因**: `request` 仅在分页/服务端排序变化时发出，本地 `sortBy` 变化不触发。
- **解决方案**: 用 `header-cell-size` 插槽自行渲染 `q-th` 并绑定点击处理，仅在层级存在文件夹时请求统计。

### [2026-12-14] E2E 文本子串匹配命中同义菜单项
- **现象**: 点击 "Download" 的用例失败，实际匹配到了 "Download as ZIP"。
- **根因**: Playwright `getByText` 默认子串/模糊匹配。
- **解决方案**: 菜单项断言使用精确匹配（`exact: true` 或完整 role 名），避免新功能文案破坏既有选择器。

### [2026-12-14] 混合 changeset 与 ignore 列表
- **现象**: 变更集声明了被 `.changeset/config.json` 忽略的包，CI `changeset status` 失败。
- **根因**: 忽略列表中的包不能出现在 changeset 声明里。
- **解决方案**: 变更集只声明 `r2-explorer`；本机旧 git 下需人工核对声明的包名与 `.changeset/config.json` 的 ignore 列表无交集。

## CI 与协作流程

### [2026-12-15] PR 门禁的 AI Review 层因缺少 `LLM_API_KEY` 永远被跳过
- **现象**: `agent-pr-review.yml` 的 `ai-code-review` job 每次只输出 warning 就结束，PR 下没有任何 AI 评论。
- **根因**: 工作流依赖 `secrets.LLM_API_KEY`，而仓库 Secrets 只有 Cloudflare 部署用的三项，该分支成为死代码，且把 diff 发第三方与确定性门禁原则冲突。
- **解决方案**: 删除 LLM job，改用 `agent-pr-gate.yml` 确定性门禁 + 本地 Coding Agent 按 `docs/skills/pr-review/SKILL.md` 语义审查（见 ADR 0005）。

### [2026-12-15] 机器人 PR 无法填中文交接单导致门禁红灯
- **现象**: dependabot/renovate 的 PR 分支名不合约定、正文是英文自动文案，门禁要求人工补交接单才能变绿。
- **根因**: 门禁按人工 PR 同一标准检查，而机器人无法满足命名与模板章节要求。
- **解决方案**: 门禁识别 `author.type=Bot` 或 `dependabot/*`、`renovate/*` 分支后跳过命名与交接单检查，其余检查照常（见 `agent-pr-gate.yml` 与 ADR 0005）。

### [2026-12-16] git diff 默认转义中文路径导致路径联动被绕过
- **现象**: `git diff --name-only` 输出 `"packages/worker/\346\265\213\350\257\225.ts"`，前导引号使 `startsWith('packages/worker/')` 为 false，worker/dashboard 路径校验与文件名校验全部失效。
- **根因**: git 默认 `core.quotepath=true` 会把非 ASCII 字节转义并加引号。
- **解决方案**: 门禁中所有 `git diff` 统一加 `-c core.quotepath=false`，并保留非 ASCII 文件名红灯校验。

### [2026-12-16] edited 事件重打 needs:review 标签
- **现象**: 语义审查后移除 `needs:review`，仅修改 PR 标题或错别字再次触发 `edited`，标签被重新打回。
- **根因**: `handoff-report` 对所有通过的运行无条件 `addLabels`，未比较交接评论里的正文摘要。
- **解决方案**: 读取已有评论中的 `bodyDigest` 与 `✅ 通过`，仅当 `action === 'edited'` 且摘要一致时跳过打标。

### [2026-12-16] PR 模板与门禁语言规范漂移
- **现象**: 仓库模板为中文标题、门禁接受中英文别名，而协作规范要求 PR 标题与正文标题行为英文 ASCII；同时 SKILL 命令把审查报告写到仓库根目录 `review.md`。
- **根因**: 落地时沿用了旧中文模板，未同步英文强制校验与英文标题四段式。
- **解决方案**: 模板改为 `Summary / Verification & Testing / Lessons Learned / Risks & Handoff`，门禁只认英文别名并校验标题/标题行/文件路径 ASCII；审查报告写入 `/tmp/review_<PR>.md`。

### [2026-12-21] 公共空间改为口令门禁后，原生 Basic 凭据管理员仍看到密码门
- **现象**: `auth-navigation` E2E 中浏览器已缓存 Basic 凭据、dashboard 无 session token，从私有页进入 `/public` 仍弹出 Public space password。
- **根因**: 浏览器只对触发过 401 的 `/api/` 保护空间自动附加 Basic 凭据，`/public/config`、`/pub/*` 收不到 `Authorization`；`isVerifiedDashboardAdmin` 因此为 false。
- **解决方案**: 新增 `POST /api/public/session`（位于 `/api/*` 鉴权之后，仅对已验证管理员签发普通公共空间会话 Cookie），公开页启动时调用 `ensurePublicAdminSession()` 再拉配置；无管理员鉴权的部署返回 403。

### [2026-12-21] 公共页 E2E 登录助手在配置加载前判断门禁导致跳过登录
- **现象**: `loginPublic()` 打开 `/public/chat` 后立即检查门禁卡片是否可见，配置请求尚未返回时卡片还不在 DOM，函数直接返回，后续等待 Connected 超时。
- **根因**: 页面先显示 spinner，`/public/config` 返回后才渲染门禁或侧栏。
- **解决方案**: 用 `expect.poll` 等待门禁卡片或 Files 按钮二者之一出现，再决定是否填写密码。

### [2026-12-21] Vitest 中伪造 WebSocket 被 Vue 响应式代理导致事件回调提前返回
- **现象**: `ChatWorkspace` 组件测试里 socket 的 open/welcome/close 回调全部不生效，状态停在 connecting。
- **根因**: 普通对象赋给组件 `data` 后被 Vue 包成 Proxy，回调里 `this.ws !== ws` 恒为真而直接 return；真实 WebSocket 不会被代理。
- **解决方案**: 测试用 `markRaw()` 包装假 socket，保持与真实 WebSocket 相同的对象身份语义。

### [2026-12-21] workflow_dispatch 无法触发仅存在于功能分支的新工作流
- **现象**: 为一次性运维任务在临时分支新增 `r2-lifecycle.yml`，`gh workflow run r2-lifecycle.yml --ref <分支>` 返回 404 `not found on the default branch`。
- **根因**: GitHub 的 `workflow_dispatch` 要求工作流文件存在于默认分支（本仓库为 `main`），只放在功能分支上无法被发现；`--ref` 只决定运行时检出哪份代码。
- **解决方案**: 不改 `main`，在临时分支给默认分支已有的 `deploy.yml` 增加可选 `task` 输入与条件 job（`if: inputs.task == 'lifecycle'`，原 `deploy` job 相应跳过），用 `gh workflow run deploy.yml --ref <分支> -f task=lifecycle` 执行；完成后删除临时分支。

### [2026-12-23] 公共空间出现“匿名免密进入”，实为旧 7 天会话 Cookie 残留
- **现象**: Edge 打开 `/public?view=chat` 直接进入且显示 `Guest-7071`，未弹密码门；全新无痕浏览器正常弹门，服务端 `/pub`、`/chat/*` 匿名均 401。
- **根因**: 管理员从私有页进入 `/public` 时页面自动调用 `POST /api/public/session`，签发的是 7 天 `Max-Age` 的普通访客会话 Cookie；之后即使退出/关闭浏览器，旧 Cookie 仍让页面跳过门禁。
- **解决方案**: 公开页加载时不再自动调用 `ensurePublicAdminSession()`；Cookie 去掉 `Max-Age` 改为会话级、令牌 TTL 缩短为 1 天并加 `iat` 校验，旧令牌因缺 `iat` 或超期自动失效；管理员改为每次在密码门登录并携带 dashboard 凭据换取 `admin-<short>` 会话（仅当标签页从私有 dashboard 进入 `/public` 时，过门后调用一次 `POST /api/public/session` 升级，匿名直访不发请求以免触发 Basic Auth 弹窗）；同时移除私有页跳转公共页时预置 `admin/authenticated` 的 `privateHint`。
