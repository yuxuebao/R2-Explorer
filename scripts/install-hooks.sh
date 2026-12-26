#!/usr/bin/env bash
# install-hooks.sh — 启用仓库内提交规范钩子（只影响当前 clone）。
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

git config core.hooksPath .githooks
chmod +x "$ROOT"/.githooks/commit-msg "$ROOT"/.githooks/pre-push

printf '[hooks] 已启用 core.hooksPath=.githooks\n'
printf '[hooks] commit-msg 校验 Conventional Commits、scope 白名单、小写 subject 与 Agent:/Task: trailer\n'
printf '[hooks] pre-push 在推送 develop/main 前执行 pnpm verify:quick 与 pnpm check:changeset\n'
printf '[hooks] 临时跳过门禁：VERIFY_ON_PUSH=0 git push ...\n'
