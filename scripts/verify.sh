#!/usr/bin/env bash
# verify.sh — R2-Explorer 交付前的一键验证门禁。
#
# 用法：
#   pnpm verify                  # 默认：lint + unit + build + e2e
#   pnpm verify:quick            # lint + unit + build
#   pnpm verify:e2e              # 仅 e2e（含 dashboard 构建）
#   pnpm check:changeset         # 仅校验 changeset
#   bash scripts/verify.sh --quick --changeset
#
# 麒麟 V10 SP1：若存在 .dev-runtime/env.sh 则自动 source，由它隔离宿主注入的
# NODE_OPTIONS 并注入 node fs patch；无需手写 env -u NODE_OPTIONS。
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

MODE=full
MODE_SET=0
CHECK_CHANGESET=0

usage() {
	cat <<'EOF'
用法: scripts/verify.sh [--quick|--e2e-only] [--changeset] [-h|--help]
  --quick      只跑 lint + unit + build
  --e2e-only   只跑 E2E（内部会构建 dashboard）
  --changeset  额外校验 changeset；单独使用时只做校验
  -h, --help   显示帮助
EOF
}

for arg in "$@"; do
	case "$arg" in
	--quick) MODE=quick; MODE_SET=1 ;;
	--e2e-only) MODE=e2e; MODE_SET=1 ;;
	--changeset) CHECK_CHANGESET=1 ;;
	-h | --help) usage; exit 0 ;;
	*) printf 'verify.sh: 未知参数 %s\n' "$arg" >&2; usage >&2; exit 2 ;;
	esac
done

if [ "$CHECK_CHANGESET" = 1 ] && [ "$MODE_SET" = 0 ]; then
	MODE=changeset
fi

if [ -f "$ROOT/.dev-runtime/env.sh" ]; then
	# shellcheck disable=SC1091
	. "$ROOT/.dev-runtime/env.sh"
fi

if ! command -v pnpm >/dev/null 2>&1; then
	printf 'verify.sh: 找不到 pnpm，请先安装 Node 22+ 与 pnpm@11\n' >&2
	exit 127
fi

step() {
	printf '\n==> [verify] %s\n' "$*"
}

check_changeset() {
	step 'changeset status'
	CHECK_REF=origin/develop
	if ! git show-ref --verify --quiet refs/remotes/origin/develop; then
		CHECK_REF=origin/main
	fi

	# @changesets/git 内部调用 git diff --no-relative；git < 2.3x 没有该选项。
	# 老机器上退化为「至少有一个 changeset 文件」。注意 CI 不校验 changeset
	#（changeset-check.yml 已删除），本地 check:changeset 是唯一校验。
	if git diff --name-only --no-relative HEAD >/dev/null 2>&1; then
		pnpm exec changeset status --since="$CHECK_REF"
		return
	fi

	shopt -s nullglob
	local files=("$ROOT"/.changeset/*.md)
	shopt -u nullglob
	local count=0 f
	for f in "${files[@]}"; do
		[ "$(basename "$f")" = README.md ] || count=$((count + 1))
	done
	if [ "$count" -eq 0 ]; then
		printf 'verify.sh: 未找到 changeset；运行 pnpm changeset 或 pnpm changeset --empty\n' >&2
		return 1
	fi
	printf 'verify.sh: %s 不支持 --no-relative，跳过 changeset status（CI 不校验 changeset）；发现 %d 个 changeset，请人工核对只声明 r2-explorer\n' "$(git --version)" "$count"
}

case "$MODE" in
quick)
	step 'lint'
	pnpm lint
	step 'unit tests (worker + dashboard)'
	pnpm test
	step 'build (dashboard + worker)'
	pnpm build
	;;
e2e)
	step 'e2e tests (dashboard)'
	pnpm test:e2e
	step 'e2e tests (dashboard, authenticated navigation)'
	pnpm test:e2e:auth
	;;
changeset)
	check_changeset
	;;
full)
	step 'lint'
	pnpm lint
	step 'unit tests (worker + dashboard)'
	pnpm test
	step 'build (dashboard + worker)'
	pnpm build
	step 'e2e tests (dashboard)'
	pnpm test:e2e
	step 'e2e tests (dashboard, authenticated navigation)'
	pnpm test:e2e:auth
	;;
esac

if [ "$CHECK_CHANGESET" = 1 ] && [ "$MODE" != changeset ]; then
	check_changeset
fi

printf '\n==> [verify] 全部通过（mode=%s）\n' "$MODE"
