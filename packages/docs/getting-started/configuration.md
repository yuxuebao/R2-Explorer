# Configuration

All customizations are applied in the `src/index.ts` file.

Here is all the available options:

| Name               | Type(s)                   | Description                                                                   | Examples                                                  |
|--------------------|---------------------------|-------------------------------------------------------------------------------|-----------------------------------------------------------|
| `readonly`         | `boolean` or `undefined`  | Controls the write access globally, default: `true`                           | `true`                                                    |
| `cors`             | `boolean` or `undefined`  | Enables or disables CORS access to the internal API, default: `false`         | `true`                                                    |
| `cfAccessTeamName` | `string`  or `undefined`  | When set enforces Cloudflare Access in all requests                           | `radar`  (taken from https://radar.cloudflareaccess.com/) |
| `basicAuth`        | `object` or `object[]`    | Protects `/api/*` with HTTP Basic credentials                                 | `{ username: "admin", password: "secret" }`                |
| `publicSpace`      | `object`  or `undefined`  | Enables the password-gated public space, see below                             | `{ bucket: "PUBLIC_BUCKET" }`                              |
| `chat`             | `object`  or `undefined`  | Configures the public-space chat, see below                                   | `{ enabled: false }`                                       |
| `emailRouting`     | `object`  or `undefined`  | Customize Email Explorer, read more [here](/guides/setup-email-explorer.html) | `https://demo.r2explorer.com`                             |
| `apps`             | `object`  or `undefined`  | Enable or disable dashboard apps, see below                                   | `{ notes: { enabled: false } }`                           |
| `buckets`          | `object`  or `undefined`  | Configure bucket-specific settings like public URLs                           | `{ BUCKET: { publicUrl: "https://cdn.example.com" } }`    |

`readonly` is not the same thing as "requires credentials". With `readonly` unset
it defaults to `true`, which blocks writes on `/api/*`, `/pub`, `/pub/*` and
`/chat/*`. Reads on `/api/*` stay open unless `basicAuth` or
`cfAccessTeamName` is configured; the public space is always gated by its own
space password (see below). Turning `readonly` on also locks the public space
and chat: the switch is meant to stop changes, not just the dashboard half.

`basicAuth` options (one object, or an array for several accounts):

| Name       | Type(s)  | Description                  | Examples   |
|------------|----------|------------------------------|------------|
| `username` | `string` | Accepted user name           | `admin`    |
| `password` | `string` | Accepted password            | `secret`   |

An entry missing either field is treated as unusable and authenticates nobody;
`/public/session` reports such an instance as a visitor rather than as an
administrator.

`publicSpace` options:

| Name                | Type(s)                 | Description                                                        | Examples           |
|---------------------|-------------------------|--------------------------------------------------------------------|--------------------|
| `bucket`            | `string`  or `undefined`| Binding name that holds the public space, default: `PUBLIC_BUCKET` | `PUBLIC_BUCKET`  |
| `maxBytes`          | `number`  or `undefined`| Starting storage cap for `share/`, default: 1 GB                    | `1073741824`       |
| `writeLimitPerDay`  | `number`  or `undefined`| Starting daily write allowance, default: 200                        | `200`              |
| `requestLimitPerDay`| `number`  or `undefined`| Starting daily request allowance for `/pub`, `/pub/*` and `/public/*` (reads and writes), default: 600 | `600`              |
| `uploadBytesPerDay` | `number`  or `undefined`| Starting daily upload byte allowance, default: 200 MB               | `209715200`        |

The numeric values are starting points: an administrator edits them from the
dashboard, which stores them next to the files they govern. Without `bucket` the
feature reports itself disabled instead of failing every request.

The space is gated by a shared password (default `Share2Public`, changed from
the dashboard settings). Visitors sign in at `/public`; the worker then sets an
HttpOnly session cookie. Reads and writes both need the password or a session,
and a verified dashboard administrator skips the gate. Files under `share/`
never expire on their own; add the 30-day lifecycle rule described in the
[Public Space guide](/guides/public-space.html#expiry) if the space should
clean up after itself. See [Public Space](/guides/public-space.html) for the
full model.

`chat` options (requires the public space bucket and a Durable Object binding):

| Name          | Type(s)                  | Description                                                              | Examples     |
|---------------|--------------------------|--------------------------------------------------------------------------|--------------|
| `enabled`     | `boolean` or `undefined` | Set `false` to turn chat off, default: `true`                            | `false`      |
| `binding`     | `string`  or `undefined` | Durable Object binding name, default: `CHAT_ROOM`                        | `CHAT_ROOM`  |
| `maxChannels` | `number`  or `undefined` | Maximum active channels, default: 50 (clamped to 1–200)                  | `100`        |

Chat also needs a `[[durable_objects.bindings]]` entry for `ChatRoom`, a
`new_sqlite_classes = ["ChatRoom"]` migration, an `export { ChatRoom }` from
the Worker entry point, and `/chat/*` in `run_worker_first`. Chat is disabled
without the binding. See [Chat](/guides/chat.html) for the complete setup.

`showHiddenFiles` **is active**: it is returned in `config` by the server info
endpoint, read into the dashboard store (`main-store.js`) and used by
`appUtils.js` to filter out dot-files (`obj.name.startsWith(".")`) when it is not
`true`. It defaults to `false` (hidden by default); set `showHiddenFiles: true` to
show dot-files by default. Only `dashboardUrl` is still declared on
`R2ExplorerConfig` without any runtime reader — it is a candidate for removal.

`emailRouting` options:

| Name           | Type(s)                  | Description                              | Examples                                               |
|----------------|--------------------------|------------------------------------------|--------------------------------------------------------|
| `targetBucket` | `string`  or `undefined` | Bucket name that will receive the emails | `my-emails` (assuming my-emails is a real bucket name) |

`apps` options:

| Name    | Type(s)                  | Description                                                             | Examples                           |
|---------|--------------------------|-------------------------------------------------------------------------|------------------------------------|
| `notes` | `object` or `undefined`  | Set `{ notes: { enabled: false } }` to hide the Notes app, enabled by default | `{ notes: { enabled: false } }` |

:::tip
Disabling an app only hides it in the dashboard UI. Direct API access to its underlying R2 prefix (e.g. `.r2-explorer/notes/` for Notes) is still allowed if `readonly` is `false`.
:::

`buckets` options (per bucket):

| Name        | Type(s)                  | Description                              | Examples                  |
|-------------|--------------------------|------------------------------------------|---------------------------|
| `publicUrl` | `string` or `undefined`  | Public URL prefix for the bucket's files | `https://cdn.example.com` |

## Disabling readonly mode

For security reasons, by default your application will be in read only mode, to disable this, just update your
`src/index.ts` file, like this:

```ts
import { R2Explorer } from 'r2-explorer';

export default R2Explorer({ readonly: false });
```

After this, just deploy your application normally with:

```bash
wrangler deploy
```

:::danger
Disabling read only mode, allows **anyone** to upload and change your bucket!

It is highly recommended to enable authentication in your application, read more [here](./security.html)
:::

## Setup Custom Domain

To setup a custom domain, just open
the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/workers/services/view/:worker/production/settings#domains)
and go to Workers & Pages ->
your worker -> Triggers. And click "Add Custom Domain".

![Cloudflare Workers Dashboard](/assets/custom-domain.png)

## Configuring Email Explorer target bucket

By default emails will go to the 1º bucket configured in your `wrangler.toml` file, but you can overwrite it
in the `index.ts` file, like:

```ts
import { R2Explorer } from 'r2-explorer';

export default R2Explorer({
  readonly: false, emailRouting: {
    targetBucket: 'my-email-bucket'
  }
});
```

After this, just deploy your application normally with:

```bash
wrangler deploy
```

## Configuring Bucket Public URLs

If your R2 bucket is connected to a public domain (via Custom Domains or r2.dev), you can configure a public URL for it. This enables the "Copy Public URL" option in the file context menu, allowing you to quickly copy shareable links to your files.

```ts
import { R2Explorer } from 'r2-explorer';

export default R2Explorer({
  buckets: {
    'my-bucket': {
      publicUrl: 'https://cdn.example.com'
    }
  }
});
```

When configured, right-clicking a file in the specified bucket will show a "Copy Public URL" option that copies a URL like `https://cdn.example.com/path/to/file.jpg` to your clipboard.

:::tip
The `publicUrl` should be the base URL without a trailing slash. The file path will be appended automatically.
:::