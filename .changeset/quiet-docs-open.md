---
"r2-explorer": patch
---

Make the generated OpenAPI documentation reachable and add a written API reference:

- The Chanfana document routes (`/openapi.json`, `/openapi.yaml`, `/docs`, `/redocs`) were not in the Workers Assets `run_worker_first` list, so the SPA fallback answered every one of them with the dashboard HTML. Add them to the shipped `wrangler.toml`, the dev/E2E configs and the deployment action's generated config.
- Add a VitePress `API Reference` page covering all endpoints, the three authentication classes, base64 key conventions, error codes and the anonymous `/pub/*` routes that are outside the OpenAPI spec. It is linked from the top nav and sidebar.
