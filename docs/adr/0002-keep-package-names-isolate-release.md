# ADR 0002：保留上游包名，仅隔离发布链

- 状态：已采纳（2026-12-09）
- 相关文件：`FORK.md`、`.github/workflows/publish.yml`、`.github/workflows/fork-release.yml`

## 背景

本仓库是独立发行线，需要与上游 npm 包 `r2-explorer` 区分，同时希望长期合入上游改动并保持向上游提交 PR 的能力。改包名会触及两个 workspace 包名、根脚本 `--filter`、`template/wrangler.toml`、`.changeset/config.json`、文档等 7 处上游高改动文件。

## 决定

包名继续使用 `r2-explorer` / `r2-explorer-dashboard`，通过发布链隔离：`publish.yml` 带仓库守卫不执行；fork 产物走 `release:artifact` 或 `v*-fork.*` 标签触发 `fork-release.yml` 输出 tarball/Release。仓库内 `package.json` 的 `version` 保持上游基线，fork 序号在 CI 打包时注入。

## 后果

- 不能通过 `pnpm add r2-explorer` 获得本仓库代码，只能安装 tarball。
- 禁止执行 `changeset publish`；发版只能在 `main` 上打标签。
- 因包名未变，上游同步时的冲突面最小，且通用能力仍可干净地提回上游。
