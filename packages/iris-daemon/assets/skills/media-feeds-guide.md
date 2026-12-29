---
name: media-feeds-guide
description: Brokered `media` (Plex/Media catalog, library, requests) and `feeds` (RSS/Atom briefing, search, starring, mark-read) CLIs on PATH.
version: 1.0.0
platforms: [macos]
---

# Media & Feeds CLIs (`media`, `feeds`)

Invoke `media` and `feeds` by bare command name on `PATH` so they route through Iris's host broker (`iris-proxy`) outside Seatbelt. Session cookies and CSRF tokens stay host-side in `~/.iris/secrets/` and never appear in CLI output. Pass `--json` anywhere on either CLI for structured JSON output.

## Media (`media`) — Plex & Household Media

Media talks to `https://media.tailnet-1a49.ts.net` using a host-stored Plex session.

### First-Time Sign-In (Plex PIN Flow)

1. Check session status: `media auth status`.
2. If not signed in, run `media auth start` and share the printed `authorizationUrl` with Jerred so he can approve with Plex in his browser.
3. Once Jerred approves, run `media auth poll` to save the session (`0600` in host secrets) and clear the pending login.

### Commands

| Need                         | Command                                                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Search TMDB + library status | `media search "Dune" [--page N]`                                                                                                       |
| Discover popular/trending    | `media discover <trending\|popular_movies\|popular_series\|upcoming_movies\|on_the_air> [--page N]`                                    |
| Inspect title details        | `media details <movie\|series> <tmdbId>`                                                                                               |
| Browse household library     | `media library [--query Q] [--kind all\|movie\|series] [--sort title\|added] [--availability all\|available\|unavailable] [--limit N]` |
| View active requests         | `media requests`                                                                                                                       |
| Request a movie or series    | `media request <movie\|series> <tmdbId> [--keep\|--temporary] [--future-only] [--include-specials]`                                    |
| Upcoming release calendar    | `media calendar [--view upcoming\|month\|tba] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--days N]`                                        |
| Recent pipeline activity     | `media activity`                                                                                                                       |

### Workflow Tips

- Always search first (`media search "<title>"`) to confirm the exact `kind` (`movie` vs `series`) and `tmdbId`, and check whether it is already available or requested before calling `media request`.
- `media request` automatically adopts the TMDB title and creates the request with a fresh idempotency key. Use `--keep` only when Jerred asks to keep a title indefinitely, and `--future-only` for ongoing shows when he only wants new episodes.

## Feeds (`feeds`) — First-Party RSS/Atom Reader

Feeds talks directly to `https://feeds.tailnet-1a49.ts.net` (authenticated automatically over Tailscale from `jobs`).

### Commands

| Need                         | Command                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Counts, categories & health  | `feeds summary`                                                                                                                      |
| List feeds (or broken feeds) | `feeds list [--failing]`                                                                                                             |
| Read or search entries       | `feeds entries [--view unread\|all\|starred\|auto-read] [--category NAME] [--feed-id N] [--query\|-q TEXT] [--limit N] [--cursor N]` |
| Mark entries read/unread     | `feeds mark-read <id...> [--unread]`                                                                                                 |
| Star or unstar entries       | `feeds star <id...> [--unstar]`                                                                                                      |
| Bulk mark read               | `feeds mark-all-read [--view ...] [--category NAME] [--feed-id N] [--query\|-q TEXT] [--exclude-starred]`                            |
| Trigger immediate poll       | `feeds refresh`                                                                                                                      |

### Morning RSS Briefing Recipe

1. Run `feeds summary` to see unread counts by category and whether any feeds are failing.
2. Pull recent unread entries (`feeds entries --view unread --limit 40 --json`) and group notable items by category with links.
3. Only run `feeds mark-read` or `feeds mark-all-read` when Jerred asks to clear items (and prefer `--exclude-starred` on bulk clears).
