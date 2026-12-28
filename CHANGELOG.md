# Changelog

## 0.1.0 (unreleased)

First release.

- `TikiAPI` client with every endpoint of the API: models, generations (create, estimate, batch, get, list, cancel),
  uploads, chat completions (with streaming), speech, transcriptions, characters, edits, account, usage, status.
- `generations.createAndWait` and `edits.editAndWait`: place an order and poll it until it is finished.
- Types generated from the OpenAPI document (`npm run gen`).
- One `TikiAPIError` for every failure; retries with backoff on network errors, 429 and 5xx for safe calls; an
  `Idempotency-Key` on every order.
- No runtime dependencies; ESM, CommonJS and type declarations; Node 18+, Bun, Deno and edge runtimes.
