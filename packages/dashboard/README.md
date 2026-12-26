# r2-explorer (r2-explorer-dashboard)

R2-Explorer

This package is part of a **pnpm workspace** — run `pnpm install` at the repository root (do not use `yarn` or standalone `npm install`).

## Install the dependencies (from the repository root)
```bash
pnpm install
```

### Start the app in development mode (hot-code reloading, error reporting, etc.)
```bash
pnpm --filter r2-explorer-dashboard dev
```

### Lint and format the files

`packages/dashboard` does not define its own `lint` or `format` scripts; Biome runs from the repository root:
```bash
# Check lint/format (auto-fixes and exits 1 on first pass if changes were needed)
pnpm lint

# Format/check this package directly
pnpm exec biome check --write packages/dashboard/src
```

### Run tests
```bash
pnpm --filter r2-explorer-dashboard test
```

### Build the app for production
```bash
pnpm --filter r2-explorer-dashboard build
```

### Customize the configuration
See [Configuring quasar.config.js](https://v2.quasar.dev/quasar-cli-vite/quasar-config-js).
