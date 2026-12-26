---
"r2-explorer": patch
---

Charge every upload against the budget it actually belongs to.

Two upload paths had grown near-copies of the same accounting and drifted
apart. The public route charges the *difference* against the file it replaces
and answers to the space's own 1 GB cap; the admin route charged the whole
declared size against the bucket total.

The second half was a real defect, not a wording problem. An admin upload into
the public bucket was checked against the bucket's 8 GB and then recorded in
the `share/` ledger. `share/` could therefore be filled past the cap the
anonymous path enforces, after which every visitor's upload answered 507 with
nothing in the space's settings to explain it. It now answers to the space's
budget as well, and answers 507 rather than 413 when that budget is what ran
out.

The whole-size charge also refused an in-place refresh on a bucket with no room
for a second copy of a file it already holds. Replacing a 900 MB file with
another 900 MB file adds nothing; both routes now charge the difference.

Both paths now share one pair of helpers (`chargeObjectWrite` /
`settleObjectWrite`) and one binding lookup (`requireBucket`), which replaced
twenty-one copies of "resolve the binding, reject a non-bucket, throw
`Bucket binding not found`".
