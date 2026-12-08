# Development

Two packages ship from this repository: the Worker (`packages/worker`, published
as `r2-explorer`) and the dashboard (`packages/dashboard`, a Quasar SPA deployed
to Cloudflare Pages). Both are driven by the root `package.json` scripts — there
is no Makefile.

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

Releases are published from the root, through changesets:

```bash
pnpm changeset     # describe the change
pnpm release       # build, publint the tarball, then changeset publish
```

## Tests

```bash
pnpm lint       # biome over src, tests and e2e
pnpm test       # worker (tsc + vitest) and dashboard (vitest)
pnpm test:e2e   # builds the dashboard, then playwright
pnpm verify     # lint + unit + e2e + build, the pre-push gate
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
