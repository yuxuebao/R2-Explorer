---
name: pr-review
description: 对照 AGENTS.md、docs/lessons.md 与 docs/adr 审查 Pull Request，并在 PR 下发表审查评论；用户说「审查 PR」「review 这个 PR」「pr-review」时使用。
---

# PR Review（Coding Agent 本地语义审查）

## 步骤

1. 读取 PR 元数据与交接单：
   ```bash
   gh pr view <PR_NUMBER> --json title,body,headRefName,baseRefName,files,commits
   ```
   若交接评论里的「交接单摘要」与当前正文不一致，说明正文在审查后被改过，需要重新读取最新正文与 Diff 再下结论。
2. 获取完整 Diff（排除锁文件与大产物）：
   ```bash
   gh pr diff <PR_NUMBER> > "${TMPDIR:-/tmp}/pr_<PR_NUMBER>.diff"
   ```
   Windows 原生 shell 若没有 `/tmp`，可改用仓库外临时目录或当前目录下的 `.tmp/`（记得清理且勿提交）。
   若 `gh` 未安装或未登录，降级为：使用 Coding Agent 的 GitHub 连接器/MCP 或 `gh` CLI 读取 PR；或让用户在对话中粘贴 Diff；或 `git fetch origin pull/<PR_NUMBER>/head:pr-<PR_NUMBER> && git diff origin/<base>...pr-<PR_NUMBER>`。
3. 读取仓库契约：`AGENTS.md`、`CONTRIBUTING.md`、`docs/lessons.md`、`docs/adr/*.md`。
   门禁语言约束：PR 标题、PR 正文 Markdown 标题行与变更文件路径必须为英文（ASCII）；模板固定使用 `Summary` / `Verification & Testing` / `Lessons Learned` / `Risks & Handoff` 四个英文标题，正文内容语言不限。
4. 按以下维度审查并给出结论：
   - 【红线与规范合规性】是否违反 `AGENTS.md`（硬编码密钥、吞错误、无关重构、未同步文档或变更说明）；
   - 【历史经验防复发】是否重犯 `docs/lessons.md` 已记录的坑；
   - 【架构决策一致性】是否与 `docs/adr/` 冲突且未说明理由；
   - 【交接单一致性】代码实际改动与 PR 描述中的变更摘要、验证结果是否一致；
   - 【潜在 Bug 与风险】边界条件、权限/身份一致性、资源释放、并发与缓存问题。
5. 输出中文审查报告：结论（✅ 通过 / ⚠️ 建议修改 / ❌ 拒绝合并）+ 具体问题与可执行修改建议（带文件路径与行号），不写客套话。
6. 将报告写入仓库外的临时文件（不要写在仓库根目录，避免误提交），再发布到 PR：
   ```bash
   REPORT="${TMPDIR:-/tmp}/review_<PR_NUMBER>.md"
   gh pr comment <PR_NUMBER> --body-file "$REPORT"
   ```
   Windows 原生 shell 没有 `/tmp` 时改用仓库外临时目录，或当前目录下已忽略的 `.tmp/`（并确保不提交）。
7. 回评后移除待审标签，表示语义审查已完成：
   ```bash
   gh pr edit <PR_NUMBER> --remove-label needs:review
   ```

## 大 PR 与二进制文件

- Diff 超过约 2000 行时，按文件分批读取（`git diff --stat` 列出优先级，先看 `src/` 与配置/鉴权改动）；不要只读截断后的首屏就下结论。
- 二进制/生成物（`dist/`、锁文件、图片、`*.tgz`）跳过内容审查，只确认是否本应提交。
- 报告过长时，把重复性问题合并为一条并列出受影响文件，避免刷屏。

## 约束

- 只读审查，不直接修改 PR 分支；需要修复时由主任务按用户指示另行处理。
- 不臆造未在 Diff 中出现的改动；引用问题时给出文件路径与行号。
- 如果本次审查发现了 `docs/lessons.md` 未收录的通用坑，提醒用户是否追加条目。
