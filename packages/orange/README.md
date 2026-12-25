# Orange (`@shepherdjerred/orange`)

Minimal first-party unofficial Hacker News web frontend (`https://orange.sjer.red`, not affiliated with Y Combinator) preserving classic HN's visual restraint (`#f6f6ef` + `#ff6600`, plus warm dark mode and mobile touch targets) with:

- **HN login as SSO + full write proxy:** Sign in with your HN username + password (forwarded once to `news.ycombinator.com/login`, never stored) or paste an HN `user` cookie. Encrypts the HN session cookie at rest (AES-256-GCM) to proxy upvotes, favorites, hides, replies, comment edits/deletes, and submissions under per-IP/per-user/global rate limits and a circuit breaker.
- **Synced 1P personal layer (PostgreSQL):** Inline user notes with color tags and user muting/collapsing, synced read/visited dimming, `+N new` comment deltas and new-since-last-visit comment highlights, personal bookmarks, hidden stories, and domain/keyword mute filters.
- **Chronological view (`/chrono`):** Selects stories the way hckrnews.com does. A 5-minute Temporal schedule (`orange-rank-snapshot`) records when each story first reaches the front page. `top 10`, `top 20`, and `top 50%` keep the highest-scoring stories of each UTC day, `homepage` shows what is on the front page now, and `all` shows everything that reached it. The same run refreshes recent scores and fills past days that hold too few stories (`src/server/chrono/`).
- **Topic filters and folders (`/filters`, `/folder/:slug`):** Stories are scored against 12 built-in topics and up to 10 free-text categories per account. Readers hide, dim, or tag topics; signed-out choices stay in the browser and move into the account at sign-in.
- **Saved (`/saved`):** Bookmarks made here and favorites from Hacker News. Hacker News lists favorites only by ID, so titles are looked up through Algolia the first time they are shown, then stored. A favorite comment shows its story's title and the start of its text.
- **Reader links:** On the story page. Gift and archive links that people posted in the comments, `xcancel.com` for X posts, and archive.today or Wayback otherwise.
- **Themes:** Classic (Hacker News) and Catppuccin (Latte and Mocha), each following the system's light or dark mode unless Settings picks one. A palette is one block of `--hn-*` tokens in `src/client/styles/tokens.css`.
- **Well-known users:** `src/shared/known-users.json` gives public figures a short tag. Add someone only if their HN profile or another public source, linked in `source`, says who they are. A reader's own note replaces the tag, and Settings turns tags off.
- **Speed:** The first script holds only the lists. Other pages, the note editor, and error reporting load later, so keep Zod and `@base-ui/react` out of what `main.tsx` imports directly. The server puts the first list or thread in the HTML when it is ready within 100 ms (`src/server/trpc/embedded-data.ts`). Threads are served from a copy up to 10 minutes old while a new one loads, and each rank snapshot refreshes the front page's 30.
- **Density:** Lists match Hacker News' spacing. A browser test holds the header at 24px and stories at most 36px apart.

## How stories are categorized

The 5-minute Temporal workflow calls `categorization.run` after each rank snapshot. For each new story, Orange fetches a short excerpt, then asks `gpt-6-luna` (through `llm-gateway`) about every category in one request. Scores are stored once per category text, so readers who share a category share its cost. The client applies the filters.

Spending is capped at $20 a month by the gateway key. Orange stops earlier on its own ledger: it warns at $16, pauses custom categories at $18, and pauses everything at $19.50 until the next UTC month.

Article excerpts are only used for scoring and never leave the server. The fetcher refuses private addresses, and the pod's network policy allows only port 443 on public addresses. It does not solve CAPTCHAs or bypass paywalls.

## HTTP Surfaces

- **Public listener (`PORT`, default `7450`):** SPA, `/trpc/*`, `/healthz`, `/readyz`. Never exposes `/metrics` or `/internal/*`.
- **Internal listener (`ORANGE_INTERNAL_PORT`, default `7451`):** Cluster-only `/internal/trpc/snapshot.run` and `/internal/trpc/categorization.run`, guarded by constant-time `Authorization: Bearer $ORANGE_MACHINE_TOKEN` for Temporal `orange-rank-snapshot`.
- **Metrics listener (`ORANGE_METRICS_PORT`, default `9470`):** Cluster-only Prometheus `/metrics` and `/healthz`.

## Bootstrap Environment Variables

| Variable                                 | Purpose                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------- |
| `HOST`, `PORT`                           | Bind address and public HTTP port (default `0.0.0.0:7450`)                       |
| `ORANGE_INTERNAL_PORT`                   | Cluster-only internal tRPC port (default `7451`)                                 |
| `ORANGE_METRICS_PORT`                    | Cluster-only Prometheus scrape port (default `9470`)                             |
| `ORANGE_PUBLIC_ORIGIN`                   | Exact browser origin for CSRF `Origin` checks (e.g. `https://orange.sjer.red`)   |
| `DATABASE_URL`                           | PostgreSQL connection string (Prisma 7)                                          |
| `ORANGE_COOKIE_ENCRYPTION_KEY`           | 32-byte base64url AES-256-GCM key for encrypting stored HN session cookies       |
| `ORANGE_SESSION_HMAC_KEY`                | 32-byte base64url HMAC-SHA256 key for hashing 1P browser session tokens          |
| `ORANGE_MACHINE_TOKEN`                   | Shared bearer token for Temporal internal rank-snapshot calls                    |
| `ORANGE_FIXTURE_MODE`                    | `1` for offline deterministic fixture upstream/proxy (forbidden in `production`) |
| `LLM_GATEWAY_API_KEY`, `LLM_GATEWAY_URL` | Gateway credentials for categorization; required in production                   |
| `FEATURE_FLAGS_MODE`                     | `flags` or `disabled`; deployment `orange/prod`                                  |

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
