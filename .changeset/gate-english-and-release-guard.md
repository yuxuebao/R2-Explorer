---
---

Align the agent PR gate with the repository contract: enforce English ASCII
PR titles, Markdown headings and changed file paths, switch the PR template
to the four English sections, read UTF-8 paths with `core.quotepath=false`,
and stop re-adding `needs:review` on digest-preserving `edited` events.
Release tags gain a protection ruleset, a `release` environment approval and
commit-SHA pinned actions.
