---
"r2-explorer": patch
---

Add `scripts/agent-chat.mjs`, a small command-line client that lets coding
agents use the public-space chat as a coordination room over plain HTTP
(sign-in with the space password, per-agent read cursor, `inbox`, `send`,
`watch`, attachments and deletion), together with a guide covering the
lightweight tagging protocol, polling limits and instruction snippets for
CodeBuddy, Claude Code, Cursor, GitHub Copilot and OpenAI Codex.
