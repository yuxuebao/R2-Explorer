# 项目踩坑与经验库 (Lessons Learned)

> 本文件由维护者与各 Coding Agent 共同维护。新增条目按【现象 → 根因 → 解决方案】精简记录，每条不超过 5 行；提交代码前若遇到下列未收录的坑，请直接追加。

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
- **解决方案**: 本机旧 git 下 `scripts/verify.sh` 退化为变更集文件存在性检查，不校验包名，需人工确认只声明 `r2-explorer`。**注意**：PR 专用的 `changeset-check.yml` 已于 2026-12-24 删除，**CI 不再校验 changeset**，本地 `pnpm check:changeset` 是唯一校验，旧 git 机器更不能依赖 CI 兜底。

### [2026-12-09] `rm` / `os.remove` 被 trash shim 拦截
- **现象**: 删除未跟踪文件时抛 `PermissionDenied`（`/data/.Trash-1000`）。
- **根因**: 主机 trash shim 接管删除操作且目标目录不可写。
- **解决方案**: 删未跟踪文件统一用 `git clean -f -- <显式路径>`，不用 `rm -rf`。

### [2026-12-09] 工作流路径忽略与根 `docs/`
- **现象**: 仅修改 `docs/**`、`README.md` 的推送不会触发 `Build` 工作流。
- **根因**: `.github/workflows/build.yml` 的 `paths-ignore` 已包含 `docs/**`。
- **解决方案**: 把经验库与 ADR 放在根 `docs/`（或 `packages/docs/`）下即可命中 `paths-ignore`；纯文档提交所附的空 changeset（`.changeset/**` 也已加入 `paths-ignore`）不会破坏跳过效果。改动 CI/代码时仍须附 changeset，且只要含非忽略路径就会触发 Build。

### [2026-12-15] GitHub Actions 默认 bash 开启 pipefail
- **现象**: `git diff ... | head -c 35000` 在 diff 超过 35 KB 时步骤退出 141，后续步骤不执行。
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

### [2026-12-25] 公共空间读/管理路径的错口令须走共享失败计数，但空凭据不计入
- **现象**: 读路径 `resolvePublicAccess` 与管理端点 `requirePublicManager` 带错 `X-Upload-Key` 未计入 10/10min/IP 失败预算，可绕过限流；反之若把空 header 直接送进 `verifyPublicPasswordWithLimit`，匿名探针 `/public/config`、`/public/session` 会不断 `recordRateLimitHit`，连带把同 IP 的 `/public/auth` 锁死。
- **根因**: 限流原先只在 `/public/auth` 与写路径执行；空 header 表示匿名访客而非一次猜口令，不能与带 key 的请求共用失败记账。
- **解决方案**: 读/管理路径统一调用 `verifyPublicPasswordWithLimit`，调用前先判 `provided &&`；登录、读、写、管理共享一个 `pub-key:${clientKey}` 计数，防止切换路径放大每 IP 预算。

### [2026-12-25] 探测端点须把共享口令预算的 429 收敛为既定 200 响应
- **现象**: 口令失败预算耗尽后，`/public/config`、`/public/session` 把 `resolvePublicAccess` 抛出的 429 纯文本透出，泄漏限流状态并破坏文档承诺的 200 访客响应。
- **根因**: `resolvePublicAccess` 对带 key 的锁定请求抛 `HTTPException(429)`，探测端点未拦截即冒泡。
- **解决方案**: 两处仅精确吞掉 `error instanceof HTTPException && error.status === 429` 并回落 `access = null`（其余异常重抛），保持 200 访客结构；带 key 的失败仍计入共享预算。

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
- **现象**: 变更集声明了被 `.changeset/config.json` 忽略的包，本地 `pnpm check:changeset`（`changeset status`）失败（原 PR `changeset-check.yml` 已删除，现 CI 不再拦截此类问题）。
- **根因**: 忽略列表中的包不能出现在 changeset 声明里。
- **解决方案**: 变更集只声明 `r2-explorer`；本机旧 git 下需人工核对声明的包名与 `.changeset/config.json` 的 ignore 列表无交集。

## CI 与协作流程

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
- **解决方案（仅限当时维护者特批的历史做法，现行规则禁止照搬）**: 不改 `main`，在临时分支给默认分支已有的 `deploy.yml` 增加可选 `task` 输入与条件 job（`if: inputs.task == 'lifecycle'`，原 `deploy` job 相应跳过），用 `gh workflow run deploy.yml --ref <分支> -f task=lifecycle` 执行；完成后删除临时分支。

> ⚠️ **2026-12-26 适用边界勘误**：上述「在临时远端分支修改 `deploy.yml` 并推送执行」仅为当时一次性运维的特批历史记录。按现行协作规则，**禁止未经确认门确认修改 `.github/workflows/*`，禁止向远端推送临时任务分支**，且手动 `Deploy` 工作流现已支持 `ref` 输入。同类运维需求应优先使用 `main` 上已有工作流的既有 `workflow_dispatch` 输入（如 `Deploy ref=<SHA>`）或把逻辑做成已审查合入的脚本；确需临时调整工作流时必须先走确认门获得明确授权。

### [2026-12-23] 公共空间出现“匿名免密进入”，实为旧 7 天会话 Cookie 残留
- **现象**: Edge 打开 `/public?view=chat` 直接进入且显示 `Guest-7071`，未弹密码门；全新无痕浏览器正常弹门，服务端 `/pub`、`/chat/*` 匿名均 401。
- **根因**: 管理员从私有页进入 `/public` 时页面自动调用 `POST /api/public/session`，签发的是 7 天 `Max-Age` 的普通访客会话 Cookie；之后即使退出/关闭浏览器，旧 Cookie 仍让页面跳过门禁。
- **解决方案**: 公开页加载时不再自动调用 `ensurePublicAdminSession()`；Cookie 去掉 `Max-Age` 改为会话级、令牌 TTL 缩短为 1 天并加 `iat` 校验，旧令牌因缺 `iat` 或超期自动失效；管理员改为每次在密码门登录并携带 dashboard 凭据换取 `admin-<short>` 会话（仅当标签页从私有 dashboard 进入 `/public` 时，过门后调用一次 `POST /api/public/session` 升级，匿名直访不发请求以免触发 Basic Auth 弹窗）；同时移除私有页跳转公共页时预置 `admin/authenticated` 的 `privateHint`。

### [2026-12-30] 非管理员残留 `admin-*` 显示名导致聊天握手 403 后无限重连
- **现象**: 本地 `localStorage` 存有旧 `admin-*` 显示名的非管理员访客进入聊天页后长期停在 connecting，控制台反复出现 WebSocket 握手失败。
- **根因**: 服务端对保留名（`admin` 或 `admin-` 开头，NFKC 规范化后比较）返回 403，浏览器 WebSocket 只表现为 close，客户端未做前置校验便按退避无限重连。
- **解决方案**: 客户端拨号前镜像服务端保留名校验（NFKC + trim + 小写），发现残留则清空存储并改用随机 `Guest-xxxx`，同时在页面显示错误提示；握手连续失败有界后停止重连。

### [2027-01-02] happy-dom 中 `document.hasFocus()` 默认为 false 使通知静默用例误判
- **现象**: `ChatWorkspace` 单测里「页面聚焦且位于底部时新消息不提醒」用例失败，实际走了提醒与未读计数分支。
- **根因**: happy-dom 的 `document.hasFocus()` 默认返回 `false`；部分测试环境还可能缺少该方法或调用抛错。
- **解决方案**: 组件的 `isPageFocused()` 对 `hasFocus` 缺失/异常按聚焦处理；单测显式 `vi.spyOn(document, "hasFocus")` 并用 `Object.defineProperty(document, "visibilityState", ...)` 设置可见性，`afterEach` 恢复。
