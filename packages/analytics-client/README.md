# Analytics client SDK

`@shepherdjerred/analytics-client` provides zero-dependency browser, static-site
IIFE, and Node/Bun clients for the first-party `/v1/capture` analytics ingest
service.

## Exports

- `@shepherdjerred/analytics-client/browser` — `createAnalyticsBrowserClient`
- `@shepherdjerred/analytics-client/node` — `createAnalyticsNodeClient`
- `@shepherdjerred/analytics-client/shared` — wire types and privacy/URL helpers
- `@shepherdjerred/analytics-client/iife` — minified browser bundle (`dist/t.js`)

## Browser usage

```ts
import { createAnalyticsBrowserClient } from "@shepherdjerred/analytics-client/browser";

const analytics = createAnalyticsBrowserClient({
  siteKey: "scout-for-lol",
  writeToken: "public-write-token",
  ingestHost: "https://analytics.sjer.red",
  allowedHosts: ["scout-for-lol.com"],
  capturePageview: false,
  optOutByDefault: true,
});

analytics.identify(userId);
analytics.optInCapturing();
analytics.capture("match_viewed", { queue: "ranked_solo" });
```

## Static-site IIFE usage

```html
<script
  defer
  src="/t.js"
  data-site="landing-pages"
  data-token="public-write-token"
  data-ingest="https://analytics.sjer.red"
  data-allowed-hosts="public.ts-mc.net"
  data-spa="true"
  data-friction="true"
  data-page-key-attr="pageKey"
></script>
```

The script exposes `window.sjAnalytics` with `capture`, `identify`, `reset`,
`getSessionId`, `getDistinctId`, `register`, `registerForSession`, and
`unregisterForSession`.

## Node / Bun usage

```ts
import { createAnalyticsNodeClient } from "@shepherdjerred/analytics-client/node";

const analytics = createAnalyticsNodeClient({
  ingestUrl: "https://analytics.sjer.red",
  siteKey: "streambot",
  writeToken: "server-write-token",
  disableGeoip: true,
});

analytics.capture({
  distinctId: userId,
  event: "playback_started",
  properties: { source: "discord" },
});

await analytics.shutdown();
```

## Privacy invariants

- Honours Do Not Track (`"1"` / `"yes"`) and Global Privacy Control (`true`) by
  default.
- Rejects `localhost`, `127.0.0.1`, `[::1]`, and `*.tailnet-*.ts.net` unless
  explicitly listed in `allowedHosts`.
- UX friction events (`$rageclick`, `$dead_click`) describe the element only as
  `{ tag, role?, track_id? }` where `track_id` comes solely from
  `el.closest("[data-track]")?.getAttribute("data-track")`. Element text,
  links, titles, labels, and form values are never read. They also carry the
  page's `$current_url` and `$pathname`, without the query string or hash.

## Verification

```bash
bun run build
bun run typecheck
bun run lint
bun run test
```
