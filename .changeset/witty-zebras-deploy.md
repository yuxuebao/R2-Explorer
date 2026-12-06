---
"r2-explorer": patch
---

Send the public space's paths to the Worker in deployments built by the GitHub
Actions script.

`prepareDeploy.js` generates `run_worker_first` for the deployed instance, and
it still listed only `/api/*` and `/share/*`. The template, the dev config and
the E2E config were updated when the public space landed; this generator was
not, so an instance deployed from the workflow answered `/pub` with the SPA's
`index.html`. The page then showed an empty space with nothing in the logs to
explain why.

The generated list now includes `/pub`, `/pub/*` and `/public/*`. A deployment
that predates this needs one more run of the deploy workflow.

The guide gains a section on deploying with GitHub Actions: buckets are added
to the `R2EXPLORER_BUCKETS` repository variable, because the workflow rebuilds
`wrangler.toml` on every run and a hand edit would not survive. The setup
example also lists the bare `/pub` path it had been missing.
