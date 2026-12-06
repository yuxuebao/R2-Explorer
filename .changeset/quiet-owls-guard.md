---
"r2-explorer": patch
---

Harden the unauthenticated share path against request flooding and accidental
exposure:

- Replace the sliding-window limiter with a fixed-size token bucket. The old
  counter stored one timestamp per hit (up to 10,000 keys × the limit), so a
  client rotating addresses could push an isolate towards its memory limit;
  a bucket is two numbers and checking or recording is O(1).
- Cap unauthenticated `/share/*` requests at 300 per client per hour while the
  authenticated API keeps its 1,000. A share download writes its counter back,
  so 1,000 per hour would let one address spend 24,000 of the ~32,258 daily
  Class A operations and four addresses would exhaust the 100,000 daily Worker
  requests.
- Add a per-share request cap of 30 per minute, checked before the metadata
  lookup, so a hotlinked URL fetched from many addresses cannot be used as a
  read-and-write amplifier.
- Refuse to create a share for an object under `.r2-explorer/`, and answer 404
  for a legacy share that points at one, so share metadata (password hashes)
  and the email inbox can never be read through a public link.
- Skip the bucket-wide storage scan when a write adds zero bytes; creating a
  share did a full `list()` on every cold usage cache.
- Document the real share defaults (10 days, 100 downloads, PBKDF2), rewrite the
  abuse-protection section, and add a WAF rate-limiting recipe to the budget
  guide.
