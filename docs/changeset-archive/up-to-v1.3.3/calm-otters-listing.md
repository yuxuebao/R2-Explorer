---
"r2-explorer": patch
---

Three ways the file API mishandled what it could not see.

**A bucket with many small files could not be written to at all.** The storage
total is summed from a listing, and the walk gave up after twenty pages by
answering 507 "the storage budget cannot be verified". Twenty pages is 20,000
objects, which is not the same as 8 GB: 20,000 files of 50 KB are one gigabyte,
an eighth of the allowance, and every upload, share and move into such a bucket
was refused forever. The page count is a subrequest budget, so it now ends the
walk instead of the write: what was summed is a lower bound, and a bound that
already exceeds the budget still rejects. Beyond 20,000 objects the total is
therefore a lower bound, so a very large bucket can overshoot the 8 GB margin —
the platform's own 10 GB allowance and the account-level usage alert are what
bound that. The walk also stops as soon as the sum passes the cap, rather than
reading every page to confirm what it already knows, and it caches what it found
either way — a truncated walk used to repeat on every request.

**A rejected multipart commit took the file it replaced with it.** `complete()`
overwrites the key, and a commit that turned out to be over budget was answered
by deleting that key — so a rejected upload left nothing behind, including the
object that was there before. When this isolate never saw the parts the size is
unknown until the commit lands, and the bucket is close enough to its total
budget for the post-commit check to fire, the object being replaced is now
copied first and put back when the commit is refused. The copy is only taken in
that window: it is the only state a rejection can be reached from, and copying a
large object on every overwrite would double the cost of the common case. An
upload that lied about its declared size is still deleted — that is what bounds
what one client can commit.

**The bucket root showed a folder that opened onto nothing.** The listing
filtered bookkeeping objects out of `objects` but passed `delimitedPrefixes`
through, so `.r2-explorer/` appeared as an empty folder at the root and named
every subsystem under it. Both halves are filtered now, by the same rule, so the
Notes and Email trees stay reachable while the rest does not.
