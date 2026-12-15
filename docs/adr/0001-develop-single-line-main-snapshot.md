# ADR 0001：单一工作线 `develop`，`main` 仅作发布快照

- 状态：已采纳（2026-12-14）
- 相关文件：`FORK.md`、`CONTRIBUTING.md`、`DELIVERY.md`、`.changeset/config.json`、`scripts/verify.sh`

## 背景

此前 `main`、`develop`、`feat/public-space` 三支保持同一提交并用 `git push --atomic` 同步。特性分支合入并删除后，继续维护三条同线分支会让上游同步、发版与日常迭代互相绑定。

## 决定

1. 所有开发、修复、上游同步只落在 `develop` 并只推送 `develop`。
2. `main` 是已发布快照，不自动跟进 `develop`；仅当维护者明确要求发版时执行 `git switch main && git merge --ff-only develop && git push origin main`。
3. `.changeset/config.json` 的 `baseBranch` 与 `scripts/verify.sh` 的对比基准改为 `develop`。

## 后果

- 平时 `main` 落后 `develop` 属正常状态，不是待办。
- 发版前须先快进 `main` 并推送，再在 `main` 的提交上打 `v<upstream-version>-fork.<n>` 标签。
- 旧文档中「三支同线 / `--atomic` 三支推送」的表述作废。
