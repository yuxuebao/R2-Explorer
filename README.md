<div align="center">
  <a href="https://r2explorer.com/">
    <img src="https://raw.githubusercontent.com/G4brym/R2-explorer/refs/heads/main/packages/docs/public/assets/r2-explorer-logo.png" width="500" height="auto" alt="R2-Explorer"/>
  </a>
</div>

<p align="center">
    <em>A Google Drive Interface for your Cloudflare R2 Buckets!</em>
</p>

<p align="center">
    <a href="https://github.com/G4brym/R2-Explorer/commits/main" target="_blank">
      <img src="https://img.shields.io/github/commit-activity/m/G4brym/R2-Explorer?label=Commits&style=social" alt="R2-Explorer Commits">
    </a>
    <a href="https://github.com/G4brym/R2-Explorer/issues" target="_blank">
      <img src="https://img.shields.io/github/issues/G4brym/R2-Explorer?style=social" alt="Issues">
    </a>
    <a href="https://github.com/G4brym/R2-Explorer/blob/main/LICENSE" target="_blank">
      <img src="https://img.shields.io/badge/license-MIT-brightgreen.svg?style=social" alt="Software License">
    </a>
</p>

# R2-Explorer

R2-Explorer brings a familiar Google Drive-like interface to your Cloudflare R2 storage buckets, making file management simple and intuitive.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cloudflare/templates/tree/main/r2-explorer-template)

## Quick Links

- 📚 **Documentation**: [r2explorer.com](https://r2explorer.com)
- 🎮 **Live Demo**: [demo.r2explorer.com](https://demo.r2explorer.com)
- 💻 **Source Code**: [github.com/G4brym/R2-Explorer](https://github.com/G4brym/R2-Explorer)

Available in multiple languages:
[English](https://r2explorer.com) |
[Español](https://r2explorer-com.translate.goog/?_x_tr_sl=en&_x_tr_tl=es) |
[Português](https://r2explorer-com.translate.goog/?_x_tr_sl=en&_x_tr_tl=pt-PT) |
[Français](https://r2explorer-com.translate.goog/?_x_tr_sl=en&_x_tr_tl=fr)

## Overview

R2-Explorer transforms your Cloudflare R2 storage experience with a modern, user-friendly interface. It provides powerful file management capabilities while maintaining enterprise-grade security through Cloudflare's infrastructure.

## Key Features

- **🔒 Security**
  - Basic Authentication support
  - Cloudflare Access integration
  - Self-hosted on your Cloudflare account

- **📁 File Management**
  - Drag-and-drop file upload
  - Folder creation and organization
  - Multi-part upload for large files
  - Right-click context menu for advanced options
  - HTTP/Custom metadata editing
  - **Folder Download** - Download a folder and everything under it as a streamed ZIP archive (up to 1000 files / 1 GB per download)
  - **Folder Sizes on Demand** - Sort by size to total each folder's contents; the walk runs only when you ask for it
  - **Sharable Links** - Create secure, public URLs for files with optional password protection, expiration times, and download limits

- **👀 File Handling**
  - In-browser file preview
    - PDF documents
    - Images
    - Text files
    - Markdown
    - CSV
    - Logpush files
  - In-browser file editing
  - Folder upload support

- **📧 Email Integration**
  - Receive and process emails via Cloudflare Email Routing
  - View email attachments directly in the interface

- **🌐 Public Space**
  - Optional second bucket behind a shared space password, with an HttpOnly session cookie
  - Files, Notes and Chat views; members can upload, move and delete with per-address daily quotas
  - Chat channels, attachments stored in the public space, and administrator moderation
  - New-message alerts while Chat is open: in-page toasts for the open channel and for other channels, unread badges on the channel list, an unseen counter when scrolled up, and opt-in desktop notifications when the tab is unfocused or hidden
  - Downloads are forced to `attachment` and sandboxed, so nothing uploaded there can run on your domain

## Public Space

An optional second bucket that turns the deployment into a small shared space for
people without a dashboard account: visitors enter the space password at
`/public`, and the same password lets them read, upload, move and delete files,
edit Notes, and use Chat. It is meant for a small group of people, not for
hosting a public file service.

The feature stays off until a bucket is bound to `PUBLIC_BUCKET`. Without the
binding every `/pub` request answers `503` and the dashboard shows no Public
entry, so single-bucket deployments are unaffected.

```toml
[[r2_buckets]]
binding = "PUBLIC_BUCKET"
bucket_name = "my-public-bucket"
```

Everything a visitor can see lives under `share/`; the settings object and the
password hash sit outside that prefix and the `/pub/*` routes refuse any path
that could reach them. Downloads carry `Content-Disposition: attachment` and a
sandboxing policy; any extension is accepted, and the sandboxed attachment
response keeps an uploaded `.html` or `.svg` inert on your domain. Chat
attachments live under `share/chat/` and are ordinary public-space files; chat
messages and channels live in a SQLite Durable Object (`CHAT_ROOM`, see the
[Chat guide](packages/docs/guides/chat.md)).

While the **Chat** view is open, messages from other members in the channel on
screen raise an in-page toast and a floating **new messages** button counts what
arrived while the list is scrolled up; messages in other channels raise a toast
naming the channel and an unread badge on that channel in the list, and the
toast or a desktop notification switches to the channel when clicked. An
optional, opt-in desktop notification covers the case where the tab is hidden or
unfocused. Notifications are client-side only — nothing is pushed to other pages
or to a closed tab — and desktop previews may be visible on a lock screen. See
the [Notifications section](packages/docs/guides/chat.md#notifications) of the
Chat guide.

Defaults are 1 GB of space, 95 MB per file, and four limits the dashboard's
**Settings** page can change: the space size, plus per-address daily quotas for
requests, writes and uploaded bytes. See
[the Public Space guide](packages/docs/guides/public-space.md) for the endpoints,
the on-bucket layout, the accounting rules and what the feature deliberately
does not do.

## Installation Methods

Choose the method that best suits your needs:

1. **GitHub Action (Recommended)**

   [Follow the guide here](https://r2explorer.com/getting-started/creating-a-new-project/#1st-method-github-action-recommended)

2. **Cloudflare CLI**

   [Follow the guide here](https://r2explorer.com/getting-started/creating-a-new-project/#2nd-method-create-cloudflare)

3. **Template Repository**

   [Use our template here](https://github.com/G4brym/R2-Explorer/tree/main/template)

For detailed instructions on maintaining and updating your installation, visit our [update guide](https://r2explorer.com/getting-started/updating-your-project/).

## Roadmap

We're actively working on these exciting features:

- **File Management**
  - Support for bucket names with spaces
  - File search functionality
  - Folder renaming capability
  - Image thumbnails generation

- **AI Integration**
  - Object detection using workers-ai

- **User Experience**
  - Enhanced timestamp tooltips
  - Email response capabilities
  - Advanced file type-specific editing

## Known Issues

- When using basic authentication, email inline images and assets don't load properly
- Additional issues can be found and reported on our [GitHub Issues](https://github.com/G4brym/R2-Explorer/issues) page

## Contributing

We welcome contributions! Whether it's bug fixes, new features, or documentation improvements:

1. Read the [协作规范](CONTRIBUTING.md) — branch model (`main` + `develop` only), commit convention, changesets and test gates.
2. Read the [交付流程](DELIVERY.md) — develop integration, production deploy smoke tests, release and rollback.
3. In this fork, work and push directly on `develop` (no feature branches, no Pull Requests, no GitHub Issues): run the required verification gate, include a changeset and `Agent:`/`Task:` trailers, and push to `origin develop`. Never publish to npm (`pnpm release` / `npm publish` are forbidden); releases are tag-built tarballs on `main`.

## Support

- 📚 Documentation: [r2explorer.com](https://r2explorer.com)
- 🐛 Issue Tracker: [GitHub Issues](https://github.com/G4brym/R2-Explorer/issues)

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
