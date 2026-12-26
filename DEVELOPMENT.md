# Development

Two packages ship from this repository: the Worker (`packages/worker`, packaged as
the `r2-explorer` tarball on this fork — npm publishing belongs to upstream only)
and the dashboard (`packages/dashboard`, a Quasar SPA that this fork bundles into
the Worker's static assets via `pnpm build-dashboard`; Cloudflare Pages deployment
scripts exist only for upstream-style Pages hosting and are not used by this fork's
`deploy.yml`). Both are driven by the root `package.json` scripts — there is no Makefile.

Everything needs pnpm. Install once from the repository root:

```bash
pnpm install
```

## Dashboard

```bash
pnpm build-dashboard   # quasar build -> packages/dashboard/dist/spa/
pnpm deploy-dashboard  # wrangler pages deploy --branch main
pnpm deploy-dashboard-dev
```

Day-to-day development runs the Quasar dev server:

```bash
pnpm --filter r2-explorer-dashboard dev
```

## Worker

```bash
pnpm build-worker      # bundle into packages/worker/dist/
pnpm deploy-dev-worker # wrangler deploy with the dev entry point
```

Releases on this fork are cut from Git tags on `main` (`.github/workflows/fork-release.yml`), **never through `changeset publish`**:

```bash
pnpm changeset       # or pnpm changeset --empty; describe the change for the push gate
pnpm release:artifact # local tarball build only (build + package, does NOT publish)
# Do NOT run `pnpm release` or `npm publish`: `pnpm release` runs `changeset publish` to npm.
# Official release procedure (fast-forward main → tag vX.Y.Z or vX.Y.Z-fork.n): see DELIVERY.md.
```

## Tests

```bash
pnpm lint       # biome over src, tests and e2e
pnpm test       # worker (tsc + vitest) and dashboard (vitest)
pnpm test:e2e   # builds the dashboard, then playwright
pnpm verify     # full gate: lint -> unit -> build -> e2e -> e2e:auth (required for UI/public-space/auth/quota/cross-package/deps changes); pre-push hook runs verify:quick + check:changeset
```

## Regenerating the PWA icons

The source image is `packages/dashboard/public/logo.png`; the generated icons
live in `packages/dashboard/public/icons/`. ImageMagick is required.

```bash
cd packages/dashboard/public
convert logo.png -resize '128x128' icons/favicon-128x128.png
convert logo.png -resize '96x96'   icons/favicon-96x96.png
convert logo.png -resize '32x32'   icons/favicon-32x32.png
convert logo.png -resize '16x16'   icons/favicon-16x16.png
```

`packages/dashboard-v2/` and `packages/config/` no longer exist; `icons/logo.png`
is the only other asset that needs updating by hand.
