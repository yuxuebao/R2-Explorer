# ADR 0003：目录 ZIP 流式打包与按需目录大小统计

- 状态：已采纳（2026-12-14）
- 相关文件：`packages/worker/src/foundation/folderWalk.ts`、`packages/worker/src/foundation/zip.ts`、`packages/worker/src/modules/buckets/zipFolder.ts`、`packages/worker/src/modules/buckets/folderSizes.ts`

## 背景

R2 的 delimiter 列表只把子目录折叠为 `CommonPrefixes`，不返回目录大小或最后修改时间；获取目录聚合信息只能遍历整个子树。Worker 免费档每请求最多 50 subrequest 且 CPU 只有 10ms，R2 Class A 月额度 100 万次。

## 决定

1. 抽取 `foundation/folderWalk.ts` 作为唯一子树遍历器，ZIP 与目录大小共用，统一过滤 `.r2-explorer/` 与应用内部键。
2. 目录 ZIP 采用零依赖流式生成（store/deflate-raw、UTF-8 文件名、数据描述符），上限 1000 个文件 / 1 GB，超限先返回 413 JSON。
3. 目录大小 `GET /api/buckets/:bucket/folder-sizes` 仅在 dashboard 点击 Size 列排序时请求；一次平铺遍历按首段聚合，页预算 5 页（5,000 对象），超出返回 `partial: true` 由前端显示下界；isolate 内缓存 60 秒。
4. 不提供目录 `lastModified`（marker 对象时间不可靠），公共空间不开放该统计入口。

## 后果

- 单次目录大小查询成本上限为 6 次 Class A，重复排序或返回上级命中缓存为 0。
- 公共空间 600 请求/日的额度论证不被该功能打破（入口未接入）。
- 目录行默认仍显示 `--`，只有用户主动排序才承担遍历成本。
