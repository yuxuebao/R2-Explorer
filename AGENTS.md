# R2-Explorer Agent Guide

> 协作与交付以 [`CONTRIBUTING.md`](CONTRIBUTING.md) 和 [`DELIVERY.md`](DELIVERY.md) 为准：分支、提交、变更集、测试门禁、发布与回滚规则均在那两份文件中维护。

## Agent 协作契约（修改代码前必读）

1. **先读经验库**：动手前阅读 [`docs/lessons.md`](docs/lessons.md)，其中记录了本项目的环境限制与高发坑（路由顺序、空 query 参数、R2/Worker 额度预算、E2E 选择器等）。
2. **尊重架构决策**：[`docs/adr/`](docs/adr/) 中已采纳的决定（发行线策略、包名与发布链、目录 ZIP/大小统计、多 Agent 契约）未经用户确认不得推翻；新增重要选型时按 `NNNN-<slug>.md` 追加 ADR。
3. **强制沉淀**：当你修复了非显而易见的 Bug、绕过了环境限制，或用户纠正了你的做法时，提交前必须向 `docs/lessons.md` 追加一条不超过 5 行的【现象 → 根因 → 解决方案】记录。
4. **PR 交接**：开 PR 时使用 [`.github/pull_request_template.md`](.github/pull_request_template.md) 完整填写（四个英文标题：`Summary` / `Verification & Testing` / `Lessons Learned` / `Risks & Handoff`；PR 标题、正文 Markdown 标题行与变更文件路径必须为 ASCII 英文，正文内容语言不限，验证项接受 `N/A` / `not applicable` / `不适用`）；`.github/workflows/agent-pr-gate.yml` 只做确定性门禁（上述英文规范对人工与机器人 PR 均生效；人工 PR 另有分支命名与 ADR 变更黄色提示，交接单章节非空、验证项勾选与改动路径联动为红灯；机器人 PR 跳过命名与交接单检查；草稿 PR 跳过），并在 PR 下发布交接报告评论与 `needs:review` 标签（仅首次通过、新推送或正文摘要变化时打标）；**不调用外部 LLM**。语义级 Review 由本地 Coding Agent 按 [`docs/skills/pr-review/SKILL.md`](docs/skills/pr-review/SKILL.md) 对照本文件、`docs/lessons.md`、`docs/adr/` 与 PR Diff 完成后用 `gh pr comment` 回写，并移除 `needs:review` 标签。
5. **本 fork 工作线**：日常开发/修复/上游同步只落 `develop` 并只推 `develop`；`main` 是发布快照，仅在维护者要求发版时快进。

## Project Overview

R2-Explorer is a Google Drive-like interface for Cloudflare R2 storage buckets, built as a serverless application on Cloudflare Workers. It provides an intuitive web-based UI for managing R2 object storage with features like drag-and-drop uploads, file previews, folder management, and email integration.

**Key Characteristics:**
- Serverless architecture using Cloudflare Workers
- Monorepo structure managed with pnpm workspaces
- TypeScript-based backend with Hono framework
- Vue 3 + Quasar frontend
- Published as an npm package for easy deployment
- Zero dependencies on external servers (fully self-hosted on Cloudflare)

## Architecture

### Project Structure

```
R2-Explorer/
├── packages/
│   ├── worker/          # Backend API (Cloudflare Worker)
│   ├── dashboard/       # Frontend UI (Vue 3 + Quasar)
│   ├── docs/           # Documentation site
│   └── github-action/  # GitHub Action for deployment
├── template/           # Starter template for users
├── package.json        # Root workspace config
└── pnpm-workspace.yaml # Monorepo configuration
```

### Core Components

#### 1. Worker Package (`packages/worker/`)
- **Technology:** TypeScript, Hono, Chanfana (OpenAPI framework)
- **Entry Point:** `src/index.ts`
- **Purpose:** REST API that interfaces with Cloudflare R2 buckets
- **Key Features:**
  - R2 bucket operations (CRUD)
  - Multipart upload support
  - Public sharing links with password protection and expiration
  - Email routing integration
  - Basic auth and Cloudflare Access authentication
  - Read-only mode support

**Main Export:**
```typescript
export function R2Explorer(config?: R2ExplorerConfig)
```

**API Routes:**
- `/api/server/config` - Server configuration
- `/api/buckets/:bucket` - List objects
- `/api/buckets/:bucket/:key` - Get/Head/Post object
- `/api/buckets/:bucket/move` - Move objects
- `/api/buckets/:bucket/copy` - Copy objects, including across buckets
- `/api/buckets/:bucket/folder` - Create folders
- `/api/buckets/:bucket/folder/move` - Move a folder
- `/api/buckets/:bucket/folder/copy` - Copy a folder
- `/api/buckets/:bucket/folder/delete` - Delete a folder
- `/api/buckets/:bucket/upload` - Upload files
- `/api/buckets/:bucket/multipart/create` - Start a multipart upload
- `/api/buckets/:bucket/multipart/upload` - Upload one part
- `/api/buckets/:bucket/multipart/complete` - Commit the parts
- `/api/buckets/:bucket/delete` - Delete objects
- `/api/buckets/:bucket/:key/head` - Head an object (GET form, for clients that cannot send HEAD)
- `/api/buckets/:bucket/:key/share` - Create public share link
- `/api/buckets/:bucket/shares` - List all share links
- `/api/buckets/:bucket/share/:shareId` - Delete/revoke share link
- `/api/buckets/:bucket/zip` - Download a folder as a streamed ZIP (`?prefix=` base64, `?info=1` for a size summary instead of the archive)
- `/api/buckets/:bucket/folder-sizes` - Bytes per folder at one level (`?prefix=` base64; one capped walk, `partial: true` past the page budget)
- `/api/emails/send` - Send emails
- `/api/public/settings` - Read (`GET`) or update (`POST`) the public space settings; writes pass through `requirePublicManager`
- `/api/public/clear` - Delete every file in the public space
- `/api/public/copy-to-private` - Copy the public space into a private bucket
- `/api/public/session` - Mint a public-space session cookie for a verified dashboard administrator (`POST`)
- `/api/public/chat/channels` - List chat channels as an administrator (`GET`)
- `/api/public/chat/channels/:id/archive` - Archive or unarchive a channel (`POST`)
- `/api/public/chat/channels/:id/clear` - Delete every message and sweep attachments (`POST`)
- `/api/public/chat/messages/:id/delete` - Delete any message and its attachment (`POST`)
- `/share/:shareId` - Public access to shared file (no auth required)
- `/public/auth` - Sign in (`POST`, body `{ password }`) or clear the session cookie (`DELETE`)
- `/public/session` - Whether this browser holds the dashboard credentials
- `/public/config` - Public space settings a visitor may see (`chatEnabled` and `maxUploadBytes` only after sign-in)
- `/pub` - List the public space (`GET`, requires the space password or session)
- `/pub/move` - Rename or move one file inside the public space (`POST`)
- `/pub/folder/move` - Move a folder inside the public space (`POST`)
- `/pub/folder/delete` - Delete a folder inside the public space (`POST`)
- `/pub/*` - Public object access: `GET`/`HEAD` download, `PUT` upload or create folder, `DELETE` file; reads and writes require a public-space session or `X-Upload-Key`
- `/chat/channels` - List or create chat channels (`GET`/`POST`)
- `/chat/channels/:id/messages` - Read history or send a message over HTTP (`GET`/`POST`)
- `/chat/messages/:id` - Delete a message (`DELETE`, author or administrator)
- `/chat/ws` - Chat WebSocket upgrade; same-origin `Origin` required

### Chat storage

Chat state lives in a single SQLite-backed Durable Object (`ChatRoom`, class in
`packages/worker/src/chat/ChatRoom.ts`, bound as `CHAT_ROOM`, object name
`global`). Channels, messages and members are SQLite tables; attachments are
ordinary public-space objects under `share/chat/<channelId>/`. The browser uses
WebSocket Hibernation; the Worker derives the member id from the public session
so clients cannot impersonate each other. See `packages/docs/guides/chat.md`.

#### 2. Dashboard Package (`packages/dashboard/`)
- **Technology:** Vue 3, Quasar Framework, Vite
- **Purpose:** Single-page application for file management UI
- **Key Features:**
  - Drag-and-drop file uploads
  - File preview (PDF, images, text, markdown, CSV)
  - Folder navigation
  - Context menus for file operations
  - Public share link creation and management
  - Email viewer for attachments

**Build Output:** 
- Compiled to `dist/spa/` directory
- Bundled with worker package as static assets
- Served via Cloudflare Workers Assets binding

#### 3. Template (`template/`)
- **Purpose:** User-facing starter template
- **Contents:**
  - Minimal `src/index.ts` that imports and configures `r2-explorer` package
  - `wrangler.toml` for Cloudflare Workers configuration
  - Example configuration options

## Configuration

### R2ExplorerConfig Type

```typescript
type R2ExplorerConfig = {
  readonly?: boolean;           // Default: true (prevents write operations)
  cors?: boolean;               // Enable CORS for API endpoints
  cfAccessTeamName?: string;    // Cloudflare Access team name
  dashboardUrl?: string;        // Custom dashboard URL
  emailRouting?: {              // Email routing configuration
    targetBucket: string;
  } | false;
  showHiddenFiles?: boolean;    // Show files starting with .
  basicAuth?: BasicAuth | BasicAuth[]; // Basic authentication
  publicSpace?: {               // Anonymous password-gated space
    bucket?: string;            // Default: PUBLIC_BUCKET
    maxBytes?: number;
    writeLimitPerDay?: number;
    requestLimitPerDay?: number;
    uploadBytesPerDay?: number;
  };
  chat?: {                      // Public-space chat (needs CHAT_ROOM DO binding)
    enabled?: boolean;          // Default: true
    binding?: string;           // Default: CHAT_ROOM
    maxChannels?: number;       // Default: 50, max: 200
  };
  apps?: { notes?: { enabled?: boolean } };
};

type BasicAuthType = {
  username: string;
  password: string;
};
```

### Environment Bindings (wrangler.toml)

```toml
[[r2_buckets]]
binding = "BUCKET_NAME"  # Access via env.BUCKET_NAME in code
bucket_name = "actual-bucket-name"

# Chat (optional): one SQLite Durable Object shared by every channel.
[[durable_objects.bindings]]
name = "CHAT_ROOM"
class_name = "ChatRoom"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["ChatRoom"]

# Assets binding (automatic)
assets = { 
  directory = "node_modules/r2-explorer/dashboard",
  binding = "ASSETS",
  html_handling = "auto-trailing-slash",
  not_found_handling = "single-page-application"
}
```

## Development Workflow

### Prerequisites
- Node.js (v22+; 24.x recommended, workflows use `22.x` and `24.x` - wrangler 4.127+ requires Node 22+)
- pnpm package manager
- Cloudflare account with R2 enabled
- Wrangler CLI (included as dev dependency)

### Setup
```bash
# Install dependencies
pnpm install

# Build everything
pnpm build

# Build individual packages
pnpm build-dashboard  # Builds Vue SPA
pnpm build-worker     # Builds TypeScript + bundles dashboard
```

### Development Commands
```bash
# Lint code (uses Biome)
pnpm lint

# Build dashboard
pnpm build-dashboard

# Build worker
pnpm build-worker

# Deploy dashboard to Cloudflare Pages
pnpm deploy-dashboard      # Production
pnpm deploy-dashboard-dev  # Development

# Package for npm
pnpm package

# Publish to npm
pnpm publish-npm
```

### Git Workflow
- **Never commit directly to `main`.** Daily work lands on `develop` only: push to `develop` directly once `pnpm verify` is green, or use a `<type>/<scope>-<slug>` branch and PR for the changes listed in [`CONTRIBUTING.md`](CONTRIBUTING.md) (release snapshots, cross-package protocol changes, auth/permission changes, public-space quota/rate-limit changes). See item 5 of the agent contract above; `CONTRIBUTING.md` is authoritative for branch rules.
- **Run `pnpm lint` before every commit.** Fix any lint errors before committing (`npx @biomejs/biome check --write`).

### Changesets
Every PR must include a changeset. Run `pnpm changeset` to create one:
- User-facing changes: write a changelog entry describing what changed with examples.
- Internal-only (refactoring, CI, docs, tooling): `pnpm changeset --empty`.

### Testing
```bash
# Run all tests (worker + dashboard)
pnpm test

# Run worker tests only
pnpm --filter r2-explorer test
# or: cd packages/worker && pnpm test

# Run dashboard component tests
pnpm --filter r2-explorer-dashboard test

# Run E2E tests (required for any UI changes)
pnpm test:e2e
```

- **Any UI changes must be covered by E2E tests.** Playwright E2E tests live in `packages/dashboard/e2e/`.
- Tests use Vitest with `@cloudflare/vitest-pool-workers` for Worker runtime testing.

## Key Technical Concepts

### 1. Monorepo Structure
- Uses pnpm workspaces for package management
- Packages are linked locally during development
- Template is excluded from workspace (standalone user template)

### 2. Build Pipeline
1. **Dashboard Build:** Quasar builds Vue app to `packages/dashboard/dist/spa/`
2. **Worker Build:** 
   - tsup compiles TypeScript to CJS/ESM
   - Copies dashboard `dist/spa/` to `packages/worker/dashboard/`
   - Copies README.md and LICENSE
   - Creates npm package with all assets

### 3. Deployment Model
Users install the npm package and deploy via Wrangler:
```typescript
import { R2Explorer } from "r2-explorer";
export default R2Explorer({ /* config */ });
```

### 4. Authentication Middleware
Two authentication methods supported:
- **Basic Auth:** Hono's `basicAuth` middleware with custom verifier
- **Cloudflare Access:** `@hono/cloudflare-access` middleware

Middleware chain (in registration order):

1. Config injection on `*`
2. CORS on `/api/*` (only when `cors: true`)
3. `requestRateLimit` on `/api/*` (1000/hour), `/share/*` (300/hour), `/pub`,
   `/pub/*` and `/public/*` (per-IP daily cap from the public settings, default
   600), and `/chat/*` (1000/hour); `/pub` matches both registrations and is
   counted once
4. `ReadOnly` on `/api/*`, `/pub`, `/pub/*` and `/chat/*` when `readonly: true`
   (not `/public/*`)
5. Authentication on `/api/*` when `basicAuth` or `cfAccessTeamName` is
   configured; with neither, `/api/*` is open by design. When CF Access is
   configured, `/public/session`, `/public/config`, `/pub`, `/pub/*` and
   `/chat/*` additionally run a verdict-only guard so the page can report
   whether the browser is an administrator
6. `requirePublicAccess` on `/pub` and `/pub/*`: accepts the public-space
   session cookie, `X-Upload-Key`, or a verified dashboard administrator;
   `/public/auth` issues the cookie and `/api/public/session` mints one for an
   administrator entering from the dashboard
7. `requirePublicManager` on `/api/public/*`: no-op when dashboard auth is
   configured, for `GET`/`HEAD`, or while the default upload key is in force;
   otherwise requires a session cookie or `X-Upload-Key`
8. Route handlers (public write/move/delete handlers also charge the per-IP
   daily write and upload-byte allowances; `/chat/*` handlers call
   `requireChatAccess` and forward to the `ChatRoom` Durable Object)

`RateLimit` runs before authentication and any R2 work so an abusive client
cannot spend Workers request quota, PBKDF2 CPU or R2 operations.

### 5. Read-Only Mode
- Default mode for safety
- Middleware blocks write operations (POST, PUT, DELETE)
- Can be disabled via config for full access

### 6. Email Integration
- Cloudflare Email Routing integration
- `receiveEmail` handler processes incoming emails
- Emails stored in configured R2 bucket
- Parsed with `postal-mime` library
- Dashboard displays email with attachments

## Code Style & Conventions

### Linting
- **Tool:** Biome (replaces ESLint/Prettier)
- **Config:** `biome.json` at root
- **Auto-fix:** `npx @biomejs/biome check --write`

### TypeScript
- Strict mode enabled
- Types defined in `packages/worker/src/types.d.ts`
- OpenAPI schema generation via Chanfana

### Vue Components
- Composition API preferred
- Quasar components for UI
- Component structure:
  ```
  packages/dashboard/src/
  ├── components/     # Reusable components
  ├── pages/         # Route pages
  ├── layouts/       # Page layouts
  ├── stores/        # Pinia stores
  └── router/        # Vue Router config
  ```

## Common Agent Tasks

### Adding a New API Endpoint

1. Create endpoint class in `packages/worker/src/modules/`
2. Extend `OpenAPIRoute` from Chanfana
3. Define schema with Zod
4. Implement handler logic
5. Register in `packages/worker/src/index.ts`

Example:
```typescript
import { OpenAPIRoute } from "chanfana";
import { z } from "zod";

export class MyEndpoint extends OpenAPIRoute {
  schema = {
    request: {
      params: z.object({
        bucket: z.string(),
      }),
    },
    responses: {
      "200": { description: "Success" },
    },
  };

  async handle(c) {
    const { bucket } = await this.getValidatedData<typeof this.schema>();
    // Implementation
    return c.json({ success: true });
  }
}
```

### Modifying Dashboard UI

1. Locate relevant component in `packages/dashboard/src/`
2. Edit Vue component (template/script/style sections)
3. Use Quasar components for consistency
4. Update API calls in `appUtils.js` if needed
5. Rebuild dashboard: `pnpm build-dashboard`

### Testing Changes

1. **Worker:**
   - Add tests in `packages/worker/tests/`
   - Run: `cd packages/worker && pnpm test`

2. **Local Development:**
   - Use `wrangler dev` in template directory
   - Set up local R2 bindings or use remote

3. **Integration:**
   - Build both packages: `pnpm build`
   - Deploy to Cloudflare Workers for testing

### Publishing Updates

Versions are owned by changesets; do not edit a `package.json` version by hand.

1. Add a changeset describing the change: `pnpm changeset`
2. Build: `pnpm build`
3. Package and lint the tarball: `pnpm package`
4. Publish every pending changeset: `pnpm release` (runs `build`, `publint` and `changeset publish`)
5. Update the template dependency version to the published one

## Important Files Reference

| File | Purpose |
|------|---------|
| `packages/worker/src/index.ts` | Main worker entry point, route definitions |
| `packages/worker/src/types.d.ts` | TypeScript type definitions |
| `packages/worker/src/modules/buckets/createShareLink.ts` | Create public share links |
| `packages/worker/src/modules/buckets/getShareLink.ts` | Public share link access |
| `packages/worker/src/modules/buckets/listShares.ts` | List all share links |
| `packages/worker/src/modules/buckets/deleteShareLink.ts` | Revoke share links |
| `packages/dashboard/src/appUtils.js` | API client utilities |
| `packages/dashboard/src/pages/files/FilesFolderPage.vue` | Main file browser UI |
| `packages/dashboard/src/pages/files/FileContextMenu.vue` | File context menu with share options |
| `packages/dashboard/src/components/files/ShareFile.vue` | Share link creation and management UI |
| `packages/dashboard/src/components/utils/DragAndDrop.vue` | Drag-drop upload |
| `template/src/index.ts` | User template entry point |
| `template/wrangler.toml` | Cloudflare Workers config |
| `package.json` (root) | Monorepo scripts |
| `pnpm-workspace.yaml` | Workspace configuration |
| `biome.json` | Linting configuration |

## Debugging Tips

### Worker Issues
- Check Wrangler logs: `wrangler tail`
- Verify R2 bucket bindings in `wrangler.toml`
- Test auth configuration
- Check CORS settings if using external API calls

### Dashboard Issues
- Inspect browser console for API errors
- Verify API endpoint responses
- Check Quasar dev mode: `cd packages/dashboard && pnpm dev`
- Review `appUtils.js` for API call logic

### Build Issues
- Clear `node_modules` and reinstall: `rm -rf node_modules && pnpm install`
- Clean build outputs: `rm -rf packages/*/dist`
- Verify pnpm version compatibility
- Check tsup/vite build logs

## Security Considerations

1. **Authentication:** Always enable either Basic Auth or Cloudflare Access in production
2. **Read-Only Mode:** Keep enabled unless write access is required
3. **CORS:** Only enable if external API access is needed
4. **Secrets:** Use Wrangler secrets for sensitive config (not in code)
5. **R2 Bucket Access:** Ensure Worker only has necessary R2 permissions
6. **Share Links:** 
   - Share metadata stored in `.r2-explorer/sharable-links/` prefix
   - Passwords hashed with PBKDF2-SHA256, 100,000 iterations and a 16-byte salt
   - Expiration checked on every access
   - Public `/share/:shareId` endpoint bypasses authentication
   - Consider setting download limits for sensitive files

## Resources

- **Documentation:** https://r2explorer.com
- **Demo:** https://demo.r2explorer.com
- **Repository:** https://github.com/G4brym/R2-Explorer
- **Cloudflare R2 Docs:** https://developers.cloudflare.com/r2/
- **Hono Framework:** https://hono.dev/
- **Quasar Framework:** https://quasar.dev/
- **Chanfana (OpenAPI):** https://chanfana.pages.dev/

## Quick Start for Agents

To quickly understand a specific part of the codebase:

1. **Backend API logic:** Start with `packages/worker/src/index.ts` and explore `modules/`
2. **Frontend UI:** Check `packages/dashboard/src/pages/` for page components
3. **Configuration:** Review `packages/worker/src/types.d.ts` for available options
4. **User deployment:** See `template/` for end-user setup
5. **Build process:** Check root `package.json` scripts and individual package builds

When making changes, always:
- Run linter: `pnpm lint`
- Build affected packages: `pnpm build-[package]`
- Test locally with `wrangler dev`
- Update documentation if adding features
