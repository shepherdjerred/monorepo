---
name: web-insights
description: Query Google Search Console, Bing Webmaster Tools / IndexNow, Cloudflare edge & AI-crawler analytics, PageSpeed Insights, CrUX Core Web Vitals (live and 25-week history), local Lighthouse, and SEO/sitemap audits through toolkit. Use for search performance, indexing, AI crawler traffic, edge errors, Core Web Vitals, or SEO investigations.
---

# Web insights, search, edge & performance

Choose the matching `toolkit` surface instead of crafting raw API curls or guessing from source:

- **Google Search Console** (`toolkit gsc`, read-only): `sites`, `query`, `inspect`, `sitemaps`.
  - Accounts for Search Console's 2-day lag on `final` data; pass `--state all` for fresher rows.
  - Accepts bare domains (`--site sjer.red`), `sc-domain:...`, or full property URLs.
- **Bing Webmaster Tools & IndexNow** (`toolkit bing`): `sites`, `queries`, `pages`, `traffic`, `crawl`, `issues`, `sitemaps`, `url-info`, and `indexnow`.
  - Use `toolkit bing indexnow --dry-run` before pushing a batch of URLs; it verifies `https://<host>/<key>.txt` returns HTTP `200` with matching content before submitting.
- **Cloudflare edge & telemetry** (`toolkit edge`, reuses `CF_API_TOKEN`): `zones`, `summary`, `hosts`, `paths`, `statuses`, `bots`, `rum`, `dns`, `r2`, `speed`.
  - Always pass `--host <hostname>` (e.g. `--host sjer.red`) when inspecting `paths`, `statuses`, or `bots` on shared zones; otherwise homelab subdomains (`argocd.sjer.red`, `woodpecker.sjer.red`) dominate the results.
  - Use `bots --category ai-search|ai-training|search|all --paths --settings` to distinguish live AI fetchers (`OAI-SearchBot`, `ChatGPT-User`, `Claude-User`, `Perplexity-User`) from training crawlers (`GPTBot`, `ClaudeBot`).
  - Free-plan zones do not expose GraphQL firewall or NEL datasets; keep lookback windows within Free-plan retention (typically 24h–7d for adaptive datasets, up to 30d for daily `summary`).
- **Performance & Core Web Vitals** (`toolkit perf`):
  - `psi <url>` — Google PageSpeed Insights (hosted Lighthouse + live CrUX field metrics).
  - `cwv <url-or-origin>` — CrUX real-user p75 LCP/INP/CLS/FCP/TTFB; pass `--fallback-origin` when low-traffic URLs return `404`.
  - `history <url-or-origin>` — CrUX 25-week rolling p75 trends and deltas.
  - `local <pkg-or-url> [route]` — Local Lighthouse via Chrome. Uses production `preview` builds by default for accurate Performance scores; pass `--dev` only for fast Accessibility/SEO checks. Supports `--html <file>` and `--min-score performance=90,seo=95`.
- **SEO & sitemap audit** (`toolkit seo`):
  - `toolkit seo check <url-or-pkg>` — Zero-credential crawl of `robots.txt` + sitemaps checking HTTP status, redirects, `<title>`, meta description, canonicals, accidental `noindex`, OpenGraph tags + live `og:image` 200 checks, and JSON-LD validity.

Pair with `toolkit posthog` (`posthog-operations`) for on-site product events, AI referrals (`utm_source=chatgpt.com`, `$referring_domain`), and low-traffic real-user Web Vitals (`$web_vitals`). Never print or persist brokered keys or service-account JSON.
