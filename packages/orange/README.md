# Orange (`@shepherdjerred/orange`)

Minimal first-party unofficial Hacker News web frontend (`https://orange.sjer.red`, not affiliated with Y Combinator) preserving classic HN's visual restraint (`#f6f6ef` + `#ff6600`, plus warm dark mode and mobile touch targets) with:

- **HN login as SSO + full write proxy:** Sign in with your HN username + password (forwarded once to `news.ycombinator.com/login`, never stored) or paste an HN `user` cookie. Encrypts the HN session cookie at rest (AES-256-GCM) to proxy upvotes, favorites, hides, replies, comment edits/deletes, and submissions under per-IP/per-user/global rate limits and a circuit breaker.
- **Synced 1P personal layer (PostgreSQL):** Inline user notes with color tags and user muting/collapsing, synced read/visited dimming, `+N new` comment deltas and new-since-last-visit comment highlights, personal bookmarks, hidden stories, and domain/keyword mute filters.
- **Native `hckrnews`-style chronological view (`/chrono`):** Powered by a 5-minute Temporal schedule (`orange-rank-snapshot`) recording peak front-page ranks in PostgreSQL for `top 10`, `top 20`, `top 50%`, `homepage`, and `all` filters.

## HTTP Surfaces

- **Public listener (`PORT`, default `7450`):** SPA, `/trpc/*`, `/healthz`, `/readyz`. Never exposes `/metrics` or `/internal/*`.
- **Internal listener (`ORANGE_INTERNAL_PORT`, default `7451`):** Cluster-only `/internal/trpc/snapshot.run` guarded by constant-time `Authorization: Bearer $ORANGE_MACHINE_TOKEN` for Temporal `orange-rank-snapshot`.
- **Metrics listener (`ORANGE_METRICS_PORT`, default `9470`):** Cluster-only Prometheus `/metrics` and `/healthz`.

## Bootstrap Environment Variables

| Variable                       | Purpose                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `HOST`, `PORT`                 | Bind address and public HTTP port (default `0.0.0.0:7450`)                       |
| `ORANGE_INTERNAL_PORT`         | Cluster-only internal tRPC port (default `7451`)                                 |
| `ORANGE_METRICS_PORT`          | Cluster-only Prometheus scrape port (default `9470`)                             |
| `ORANGE_PUBLIC_ORIGIN`         | Exact browser origin for CSRF `Origin` checks (e.g. `https://orange.sjer.red`)   |
| `DATABASE_URL`                 | PostgreSQL connection string (Prisma 7)                                          |
| `ORANGE_COOKIE_ENCRYPTION_KEY` | 32-byte base64url AES-256-GCM key for encrypting stored HN session cookies       |
| `ORANGE_SESSION_HMAC_KEY`      | 32-byte base64url HMAC-SHA256 key for hashing 1P browser session tokens          |
| `ORANGE_MACHINE_TOKEN`         | Shared bearer token for Temporal internal rank-snapshot calls                    |
| `ORANGE_FIXTURE_MODE`          | `1` for offline deterministic fixture upstream/proxy (forbidden in `production`) |
| `FEATURE_FLAGS_MODE`           | `flags` or `disabled`; deployment `orange/prod`                                  |

## Commands

```bash
bun run dev:fixture    # Start offline fixture server on :7450 with seeded multi-day data
bun run dev            # Vite dev server (:7452 -> :7450)
bun run build          # Build Vite client (dist/client) and Bun server (dist/server)
bun run typecheck      # Type-check with tsrs
bun run test           # Vitest unit tests
bun run test:extended  # PostgreSQL Prisma store contract tests
bun run test:browser   # Vitest Browser Mode + axe WCAG 2.2 AA component tests
bun run test:e2e       # Playwright desktop + iPhone E2E tests
bun run lint           # Oxlint (--max-warnings=0)
```
