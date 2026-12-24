# ADR 0008：聊天消息 15 位毫秒时间戳 ID 与推送队列

- 状态：已采纳（2026-12-24）
- 相关文件：`packages/worker/src/chat/ChatRoom.ts`、`packages/worker/src/foundation/chat.ts`、`packages/dashboard/src/components/chat/ChatWorkspace.vue`、`packages/docs/guides/chat.md`、`packages/docs/api-reference.md`、`cooperation/AGENTS.md`

## 背景

聊天消息原先使用随机 UUID 作为 `id`，不便于在频道里直接引用和按时间辨认。协作约定需要统一使用 `#<messageId>` 引用消息；用户要求消息 ID 改用可读的 15 位毫秒时间戳（UTC+8），并限制发布节奏为 1 毫秒一条，冲突消息排队到下 1 毫秒推送。

## 决定

1. **ID 规则**：`YYMMDDHHMMSSmmm`（15 位，UTC+8，月/日/时/分/秒补零、毫秒补 3 位），取消息**实际推送槽位毫秒**生成；`created_at` 与 ID 时间一致。旧 UUID 消息保持可读、可删、可翻页。
2. **全局 1 毫秒一条**：在单个 `ChatRoom` Durable Object 内同步维护全局单调槽位 `slot = max(now, lastSlot + 1)`；同毫秒到达的消息按 FIFO 依次顺延。`seq` 保留为内部排序与读取游标键。
3. **方案 B 阻塞等待**：消息通过校验、幂等与限流检查后进入内存 pending 队列，等待到分配的槽位毫秒后才插入数据库、广播并返回 HTTP/WS 结果。队列不持久化；DO 重启时排队消息失败由客户端按 `clientId` 重试。
4. **队列上限**：全局 pending ≤ 1000 条，单条等待 ≥ 1 秒或队列已满分别返回 `429 queue_timeout` / `429 queue_full`，已在队列中的消息继续推送。1 秒阈值与 1000 条上限相配：满队列时等待可达约 1 秒，接近满队列时可触发 `queue_timeout`。pending 消息按接收时间计入每成员 10 条/10 秒、30 条/分钟限流；已入库消息按推送时间 `created_at` 计数，排队消息最多会在窗口中多计约 1 秒，偏保守、不会放宽限流（不新增 `received_at` 列）。
5. **取消语义**：清空或归档频道时取消该频道 pending 消息且不向频道报错；HTTP 返回 `200 { success: true, cancelled: true }`，WS 返回 `ack { clientId, cancelled: true, message: null }`，并删除已上传附件。发送方断开后排队消息继续推送。
6. **附件清理**：校验失败、`429` 拒绝、取消 pending 时删除对应已上传附件（已被其他消息引用的附件不删）。
7. **客户端展示**：Dashboard 消息头显示 `名称 [admin] #<messageId>`，完整 ID 允许换行并使用等宽字体，时间放入 `title`；`cooperation/agent-chat.mjs` 输出 `#<messageId>`，`delete` 支持 `#<messageId>`。

## 后果

- 全站聊天吞吐上限为 1,000 条/秒（1 条/毫秒），突发消息可能等待毫秒级；方案 B 下发送请求会挂起至推送槽位，客户端超时与重试依赖幂等与队列上限控制。
- DO 重启会丢失内存 pending 队列，客户端需按同一 `clientId` 重试；已入库消息不受影响。
- 清空/归档会取消排队消息并返回 `cancelled: true`，调用方需按成功处理，不能假设一定返回 `message`。
- 单条消息最长排队等待为 1 秒；限流对已入库消息按推送时间计数，排队消息最多保守多计约 1 秒。
