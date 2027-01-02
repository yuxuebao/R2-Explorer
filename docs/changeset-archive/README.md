# Changeset 历史归档

本目录存放从 `.changeset/` 移出的历史变更说明。

本 fork 的版本号由 Git tag 决定并在打包时由 `.github/workflows/fork-release.yml` 注入 `package.json`，**从不运行 `changeset version` 或 `changeset publish`**，因此 Changesets 不会自动消费 `.changeset/` 中的文件（详见 `DELIVERY.md`「版本规则」）。

- `up-to-v1.3.3/`：在 Release tag `v1.3.3`（提交 `b899a54`）之前已提交、已包含在该 tag 历史中的 48 个变更说明。
- `post-v1.3.3/`：在 tag `v1.3.3` 之后、2026-12-26 归档前提交的 11 个变更说明（含个别描述后续已移除功能的记录，仅作历史留档）；另含 2026-12-26 发版 `v1.3.4` 后按发版后清理规则从 `.changeset/` 移入的 `calm-public-cache.md`（对应 P2-9 私有缓存头修复，已在 `v1.3.4` 发布）。
- `v1.4.0/`：2027-01-02 发版 `v1.4.0`（提交 `f6789a2`）后按发版后清理规则从 `.changeset/` 移入的 `chat-notify-toast.md`（聊天新消息提示：页内 toast、未读浮条与可选桌面通知，已在 `v1.4.0` 发布）。
- `v1.5.0/`：2027-01-02 发版 `v1.5.0`（提交 `de1531c`）后按发版后清理规则从 `.changeset/` 移入的 `chat-other-channel-notify.md`（跨频道新消息通知：`notify` 帧、页内 toast 与 Open 切换、频道未读角标与桌面通知，含按频道合并 toast、归档/消失频道角标清理及 `channel_updated` 实时清理，已在 `v1.5.0` 发布）。
- `v1.5.1/`：2027-01-02 发版 `v1.5.1`（提交 `5de112c`）后按发版后清理规则从 `.changeset/` 移入的 `multipart-abort.md`（新增 `POST /api/buckets/:bucket/multipart/abort` 取消未完成分片上传、释放分片账本并清理恢复快照；`sharable-links.md` 示例对齐 base64 key 的 URL 转义）与 `multipart-abort-followups.md`（补强 abort 测试断言、预算拒绝分支在 restore 失败时也删除恢复快照、示例去掉 key 首 `/`），均已在 `v1.5.1` 发布。

移出 `.changeset/` 是为了避免积压误触发 `changeset version` 时一次性抬版本并写入过时记录；文件内容保持原样未删改，提交历史中也可追溯。
