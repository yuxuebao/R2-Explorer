# Security

## Basic Auth

Basic Auth was added in the `v1.0.2`, with support for multiple users.

To enable this feature, update your `src/index.ts` file with the desired usernames and passwords.

```ts
import { R2Explorer } from 'r2-explorer';

export default R2Explorer({ readonly: false, basicAuth: [{
    username: 'teste',
    password: 'abc'
  },{
    username: 'anotherUser',
    password: '123567'
  }]
});
```

After this, just deploy your application normally with:

```bash
wrangler deploy
```

---

You can also define just a single user like this:

```ts
import { R2Explorer } from 'r2-explorer';

export default R2Explorer({ readonly: false, basicAuth: {
    username: 'anotherUser',
    password: '123567'
  }
});
```


## Authenticating with Cloudflare Access

In order to enable Cloudflare Access authentication, you only need to get your team name.

You can find the team name, in the Zero trust dashboard -> Settings -> Custom Pages -> Team domain.

In my account the team name is `r2explorer`.

![Cloudflare Zero Trust Dashboard](/assets/cloudflare-access.png)

---

Now update your `src/index.ts` file with the team name, like this:

```ts
import { R2Explorer } from 'r2-explorer';

export default R2Explorer({ readonly: false, cfAccessTeamName: 'r2explorer' });
```

After this, just deploy your application normally with:

```bash
wrangler deploy
```

## Public space and chat

The public space is a separate area of its own bucket (`share/`) that visitors
enter with a shared space password. It is independent of dashboard
authentication:

- Every read and write under `/pub` needs a valid `r2e_public_session` cookie
  (one-day token expiry, `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, no
  `Max-Age` — a browser-session cookie) or the `X-Upload-Key` header carrying
  the same password. Signing in at `/public` sets the cookie;
  `POST /public/auth` does the same for scripts.
- The shipped default password is `Share2Public`, and the dashboard warns until
  it is changed. Changing it in the dashboard settings takes effect immediately,
  rotates the session signing secret, and signs out every visitor and chat
  connection.
- A verified dashboard administrator (`basicAuth` or Cloudflare Access) still
  passes the space password gate on every visit to `/public`; the public page
  never signs an administrator in silently. When a tab enters `/public` from
  the private dashboard, it calls `POST /api/public/session` once after the
  gate (browser Basic Auth credentials only cover `/api/*`) so the worker can
  upgrade the session to an `admin-<short>` identity; a visitor opening
  `/public` directly never triggers that request.
- Wrong passwords are limited to ten attempts per address per ten minutes, then
  `429`.
- Uploads are limited to 95 MB per file and the space's own size quota.
  Downloads are forced to `attachment` with `Content-Security-Policy: sandbox`
  and `X-Content-Type-Options: nosniff`, so an uploaded HTML or SVG file cannot
  run on your domain.
- Chat uses the same gate. Channels and messages live in a SQLite Durable
  Object; attachments are public files under `share/chat/`. Anyone with the
  space password can read every channel and message.

See [Public Space](/guides/public-space.html) and [Chat](/guides/chat.html) for
the full model.
