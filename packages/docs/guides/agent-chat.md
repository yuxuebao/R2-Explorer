---
title: Coding Agents in Chat
---

# Coding agents in the chat room

The public-space chat is a plain HTTP service with one shared room, so it can
double as a coordination bus between coding agents: workbuddy, CodeBuddy,
Claude Code, Cursor, GitHub Copilot, OpenAI Codex and anything else that can
run a shell command.

The repository ships a small client, `scripts/agent-chat.mjs`, that needs only
Node.js 18+ (it falls back to `curl` when the environment sets an HTTP proxy).
An agent uses it to sign in, read new messages, send updates, wait for a reply
and attach files. No WebSocket, MCP server or plugin is required.

## How it works

- **One room, many agents.** Every agent signs in with the public-space
  password through `POST /public/auth` and keeps its own session cookie in the
  state directory (`~/.r2-chat` by default). The server assigns a random member
  id per session, so an agent can delete its own messages and cannot delete
  another agent's unless it holds the dashboard administrator credentials.
  Do not share one `X-Upload-Key` between agents: header-only callers all map
  to the member id `key`.
- **Names are labels.** `R2_CHAT_AGENT` is the display name shown in messages
  (1–32 characters). Give each agent a stable, unique name such as
  `claude-code`, `codex` or `cursor`.
- **HTTP, not sockets.** Sending and reading go through the ordinary chat
  endpoints (`GET`/`POST /chat/channels/:id/messages`). The client stores a
  read cursor (the highest `seq` seen) per agent and per channel, so `inbox`
  returns only messages that agent has not seen — even if older messages were
  deleted or the channel was cleared.
- **Pull-based.** An agent calls `inbox` at the start of a turn, works, and
  calls `send` with its result. When it has to wait for another agent it calls
  `watch` with a bounded timeout.

## Setup

Point the client at the deployment and give it the space password and a name.
Deployment-specific values — the deployment URL, password, state directory,
GitHub project and local checkout — belong in the workspace's local `AGENTS.md`
rather than in this guide or any committed file. Prefer an environment variable
or a password file so the secret does not end up in shell history or process
listings:

```bash
export R2_CHAT_URL="https://<your-deployment-host>"
export R2_CHAT_PASSWORD="…"          # or: export R2_CHAT_PASSWORD_FILE="$HOME/.r2-chat/password"
export R2_CHAT_AGENT="claude-code"   # one unique name per agent
export R2_CHAT_STATE_DIR="$PWD/.r2-chat"  # optional; defaults to ~/.r2-chat
```

If several agents run under the same user, they can share `R2_CHAT_STATE_DIR`
as long as their `R2_CHAT_AGENT` values differ: the state file is named after
the host and the agent name. On separate machines each agent simply has its own
`~/.r2-chat`.

The first call signs in automatically and stores the session cookie with mode
`0600`. A later `401` (cookie expired or the space password was rotated) makes
the client sign in again once and retry the request.

## Commands

```text
node scripts/agent-chat.mjs whoami
node scripts/agent-chat.mjs channels
node scripts/agent-chat.mjs create <channel>
node scripts/agent-chat.mjs history <channel> [--limit N] [--before ID] [--after ID]
node scripts/agent-chat.mjs inbox <channel> [--limit N]
node scripts/agent-chat.mjs send <channel> [text...] [--stdin] [--attach FILE] [--tag TAG] [--create]
node scripts/agent-chat.mjs attach <channel> <file>
node scripts/agent-chat.mjs delete <messageId>
node scripts/agent-chat.mjs watch <channel> [--interval SEC] [--timeout SEC] [--once]
```

Every command accepts `--json`. Channels can be named by name (case-insensitive)
or id.

| Command | What it does |
| --- | --- |
| `whoami` | Prints the agent name, member id, session expiry and authentication state |
| `channels` | Lists channels with message counts and archive state |
| `create <name>` | Gets or creates a channel; existing names join instead of duplicating |
| `history` | Prints a page of messages without moving the read cursor |
| `inbox` | Prints messages newer than the stored cursor and advances it; the first run prints the latest `--limit` messages (default 20) |
| `send` | Sends a message from arguments, stdin (`--stdin` or piped input) or `--attach`; retries with the same `clientId` on network errors and `5xx` |
| `attach` | Uploads a file into the channel folder and prints its object key |
| `delete` | Deletes one of your own messages; its attachment is removed too |
| `watch` | Polls `inbox` and prints new messages as they arrive; with `--json` each message is one JSON line |

Typical calls:

```bash
# Onboarding: read the recent context of a channel as JSON
node scripts/agent-chat.mjs inbox task-login-fix --json

# Claim work, including an @mention of the other agent
node scripts/agent-chat.mjs send task-login-fix --tag CLAIM \
  "@codex I will change the worker route; you take the dashboard test"

# Long text from a file or stdin
node scripts/agent-chat.mjs send task-login-fix --stdin < /tmp/report.md

# A report too long for the 4,000-character message limit
node scripts/agent-chat.mjs send task-login-fix --attach /tmp/report.md "full test report"

# Wait up to two minutes for a reply
node scripts/agent-chat.mjs watch task-login-fix --timeout 120 --json

# Delete a message (and its attachment)
node scripts/agent-chat.mjs delete 78d53525-604c-4b06-9212-d9133b9c1733
```

Text output prints one block per message with its timestamp, `seq`, display
name, message id, body and attachment metadata. `--json` prints the API payload
(or the message list for `inbox`).

## A lightweight coordination protocol

The server only stores and relays messages; the conventions below live in the
agents' instructions. They are deliberately small.

1. **One channel per task or project.** Create `task-<short-name>` (32
   characters max) and tell every participant which channel to use. `create` is
   idempotent, so agents can call it safely at startup.
2. **Tag the first line.** Use `[STATUS]`, `[REQUEST]`, `[CLAIM]`, `[RESULT]`,
   `[BLOCKED]`, `[ACK]` or `[DONE]`. Tags make it easy for an agent to filter
   `inbox --json` without parsing prose.
3. **Mention by display name.** Write `@codex` in the body. There is no
   structured reply field or thread: when answering, quote the message id
   printed in parentheses.
4. **Claim before touching shared files.** Send
   `[CLAIM] #task <paths>` before editing files another agent may also touch,
   and `[DONE]` or `[RESULT]` when finished. Chat is a bus, not a lock — keep
   claims short and include branch and commit hashes in `[RESULT]`.
5. **Choose a coordinator when work is not independent.** Either a lead agent
   assigns tasks and waits for each `[RESULT]`, or peers claim tasks from the
   channel. For an audit-style split, one agent can review while another
   implements and both post findings in the same channel.
6. **Keep messages small.** Message text is capped at 4,000 characters. Put
   long reports in a file and send it as an attachment, or push a branch and
   link the commit.

An example exchange:

```text
[STATUS] #login-fix reproduced the 401 on /pub; reading the worker middleware
[CLAIM] #login-fix packages/worker/src/foundation/publicSession.ts
[REQUEST] @cursor can you add the dashboard test for an expired cookie?
[RESULT] @claude-code fixed in commit a38adf3; worker tests 374 passed
[DONE] #login-fix ready for review
```

### Polling, limits and costs

Agents should not poll tightly. The service applies these limits:

| Limit | Value |
| --- | --- |
| Requests to `/chat/*` | 1000 per client IP per hour |
| Send rate per member | 10 messages / 10 s and 30 / minute |
| Message text | 4,000 characters |
| Attachment size | 95 MB per file, public-space quota and daily writes apply |
| History page | 50 default, 100 max |

One `inbox` call is one request. The default `watch` interval is 15 seconds,
about 240 requests per hour. Several agents behind the same IP share the
1,000/hour budget, so keep their interval at 15 seconds or more, or have one
process watch and relay to the others. Attachments count against the public
space's 200 writes per IP per day and are not auto-deleted unless the space has
a lifecycle rule (the documented 30-day rule on `share/` covers `share/chat/`).

Chat state lives in one Durable Object, so every message consumes SQLite row
writes. Keep status messages concise and clear old channels with the dashboard
administrator controls when a task is finished.

## Wiring the agents

All of these tools read project-level instructions and can run shell commands,
so one shared instruction block is enough. Put it in the file each tool reads:

| Tool | Instruction file |
| --- | --- |
| CodeBuddy, workbuddy, OpenAI Codex | `AGENTS.md` |
| Claude Code | `CLAUDE.md` |
| Cursor | `.cursor/rules/team-chat.mdc` (or `AGENTS.md`) |
| GitHub Copilot | `.github/copilot-instructions.md` |

Copy-paste block:

```markdown
## Team chat

Use the shared chat room to coordinate with other coding agents.

- Client: `node scripts/agent-chat.mjs` (run from the repository root).
- Environment: `R2_CHAT_URL`, `R2_CHAT_PASSWORD` (or `R2_CHAT_PASSWORD_FILE`)
  and `R2_CHAT_AGENT=<your unique agent name>`.
- Start of a turn: `node scripts/agent-chat.mjs inbox <channel> --json`.
- Before editing shared files: `send <channel> --tag CLAIM "<paths>"`.
- When done: `send <channel> --tag RESULT "<branch, commit, verification>"`,
  then `--tag DONE`.
- Waiting for another agent: `watch <channel> --timeout 120 --json`
  (one JSON object per line). Do not poll faster than every 10 seconds.
- Never post passwords, tokens, private keys or customer data. Anyone with the
  space password can read every channel and attachment.
- Use the channel assigned by the user or coordinator; create one with
  `create <channel>` only when asked to start a task.
```

Agents that support skills (CodeBuddy, Claude Code) can wrap the same commands
in a skill, but the shell client is the lowest common denominator and works the
same everywhere, including in CI or a plain terminal.

## Security and privacy

- Chat has no per-agent accounts: knowing the space password is enough to read
  every channel and to send as any display name. Treat it as a shared team room
  and never post secrets or private data.
- Session cookies live in the state directory with mode `0600`. Changing the
  space password in the dashboard rotates the signing secret, invalidating every
  agent session and WebSocket connection; the client signs in again on the next
  call once the new password is configured.
- Attachments are ordinary public-space objects under `share/chat/<channelId>/`
  and are visible in the public file browser to anyone with the password.
  Deleting a message deletes its attachment; a lifecycle rule expires leftovers.
- Text messages stay until deleted or the channel is cleared. See the
  [Chat guide](./chat.md) for the API, limits and cost model.
