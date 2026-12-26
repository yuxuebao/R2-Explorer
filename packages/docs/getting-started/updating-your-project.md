# Update your project

R2 Explorer receives updates regularly, you will be prompted to update your application inside your
instance, in the bottom left connor, like this:

![Update available](/assets/update-available.png)

## Manual update

If your project tracks the **upstream npm package** (`G4brym/R2-Explorer`), update with:

```bash
npm install r2-explorer@latest --save
```

Then proceed to deploy your application:
```bash
wrangler deploy
```

If you are running the **`yuxuebao/R2-Explorer` fork**, do not use `npm install r2-explorer@latest` — npm hosts
only upstream's package. Instead download the fork's release tarball (`r2-explorer-<version>.tgz` from the
fork's GitHub Releases) into your template project and install that file:

```bash
npm install ./r2-explorer-<version>.tgz --save
wrangler deploy
```

## Update using github actions

You can check if your workers needs to update in fork github repository, by looking into the commits behind
section.

To start the update, just click sync fork and then click update branch.

**In this fork (`yuxuebao/R2-Explorer`) Sync fork updates only your git branch and triggers the `Build` CI
(lint/unit/build/E2E); it does NOT deploy your Cloudflare Worker.** After reviewing the synced commits and a
green `Build`, trigger deployment explicitly (with maintainer confirmation) from Actions → **Deploy** →
`workflow_dispatch` (`ref` = `develop` or a verified commit SHA), or via CLI:

```bash
gh workflow run deploy.yml -f ref=develop
```

Manual Deploy updates your **live production Worker** directly (no separate staging Worker).

:::warning
Update using github actions, **requires** you to setup your instance following this [tutorial here](./creating-a-new-project.html).
:::

![update](/assets/github-action/update-available.png)
