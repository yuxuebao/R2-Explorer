## Summary

<!-- 关联 Issue，例如 Closes #123；说明用户可感知的变化与关键设计/边界条件 -->

Closes #

## Verification & Testing

- [ ] `pnpm verify` 全绿（lint + unit + build + E2E）
- [ ] 新增/修改了测试：`______`
- [ ] 涉及 UI 的改动已补 E2E
- [ ] 涉及公共空间/跨桶的改动已覆盖 anonymous / admin / readonly
- [ ] 手动冒烟：认证、公开会话、Range、目标功能路径
- [ ] 【N/A】本次变更无需或无法在本地运行上述验证（如纯文档/配置），依据见下方

验证命令与关键输出（勾选 N/A 时在此写明依据或 CI 结果链接）：

```text
（贴入关键命令行输出摘要）
```

## Lessons Learned

- [ ] 本次未遇到特殊踩坑
- [ ] 已向 `docs/lessons.md` 追加【现象 → 根因 → 解决方案】条目：`______`
- [ ] 涉及架构/发行决策变更并已新增或更新 `docs/adr/`（否则勾选「不涉及」并说明）

## Risks & Handoff

- **影响范围**:
  - [ ] `packages/worker`（API / R2 / 鉴权 / 配额）
  - [ ] `packages/dashboard`（UI / 路由 / store）
  - [ ] `packages/docs` 或文档内容
  - [ ] CI / 工具链 / 依赖
  - [ ] 其他：
- **交付项**:
  - [ ] 已生成 changeset（`pnpm changeset` 或 `pnpm changeset --empty`）
  - [ ] 文档已同步（README / AGENTS / packages/docs）
  - [ ] 无凭据与本地运行时产物进入提交
  - [ ] 回滚 SHA 已记录：`______`
- **Review focus**: <!-- 希望评审者重点确认的地方，例如权限判断、缓存头、错误处理 -->
- **Follow-ups**:
