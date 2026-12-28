# Storm Account

Storm Account serves Minecraft player settings on the web. It builds a React
client and a Bun server with independent public and internal listeners.
SQLite stores one-time nonces, session token hashes, the latest game snapshot,
and the queue of requested changes.

## Run locally

From the workspace root, run `bun install --frozen-lockfile` and
`bun run --cwd packages/storm-account build`, then run
`bun run --cwd packages/storm-account start` with the bootstrap below. Use
synthetic credentials and a separate SQLite path for local testing.

| Bootstrap                                                                   | Purpose                                                                                                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `STORM_ACCOUNT_PUBLIC_ORIGIN`                                               | The exact browser origin, with no trailing slash. Mutations and sign-out require this origin.                                         |
| `STORM_ACCOUNT_LOGIN_HMAC_KEY`                                              | A 32-byte HMAC-SHA256 key encoded as unpadded Base64url. Share it with the issuing Minecraft plugin.                                  |
| `STORM_ACCOUNT_INTERNAL_TOKEN`                                              | The internal bearer token shared with the Minecraft plugin.                                                                           |
| `STORM_ACCOUNT_DATABASE_PATH`                                               | Writable database path. The image default is `/var/lib/storm-account/account.sqlite`.                                                 |
| `STORM_ACCOUNT_CLIENT_ROOT`                                                 | Directory of the built client. Defaults to `dist/client` beside the bundled server; the image sets `/usr/share/storm-account/client`. |
| `HOST`, `PORT`, `STORM_ACCOUNT_INTERNAL_PORT`, `STORM_ACCOUNT_METRICS_PORT` | Bind host and distinct public, internal, and metrics ports. Defaults are `0.0.0.0`, `7424`, `7425`, and `9464`.                       |
| `FEATURE_FLAGS_MODE`, `FLAGS_URL`, `FLAGS_DEPLOYMENT`                       | Managed Flags bootstrap. The hosted service uses `FEATURE_FLAGS_MODE=flags` and `FLAGS_DEPLOYMENT=storm/prod`.                        |

Use TLS for the hosted public origin and expose only the public port through
ingress. Keep the internal listener cluster-only in addition to its bearer
check, and keep the dedicated metrics listener (`GET /metrics` and
`GET /healthz`) cluster-only for Prometheus scraping so `/metrics` is never
exposed on the public port. Deploy one replica on the persistent SQLite volume.
All listeners expose `GET /healthz`. The `storm-account-enabled` flag can close
the website while the internal listener continues to synchronize settings and
drain requests.

## Production image

The image holds one executable, compiled ahead of time with
`bun build --compile --aot`, and the built client. It has no Bun, shell tooling
or `node_modules`. `bun run build` still writes plain JavaScript for local use,
because an executable only runs on the platform that built it.

- `storm-account --smoke` starts all three listeners with synthetic credentials
  and an in-memory database, probes them, and exits. The image build runs it.
- Stack traces name the source file and line without a source map. Breakpoints
  do not work in the executable; run the source to debug.
- The JSON imported by the server is embedded at build time. Code that finds a
  file through `import.meta` sees a path inside the executable, so pass real
  directories through the bootstrap instead.

## Minecraft integration

The language-neutral [v1 schema](contracts/web-settings-v1.schema.json)
describes the payloads. Regenerate it with `bun run generate` from this
workspace after updating the executable validators.

- For `GET /login?t=`, encode the UTF-8 JSON for `LoginClaims` as unpadded
  Base64url. Sign those encoded ASCII bytes with HMAC-SHA256. Append a period
  and the unpadded Base64url signature. The [test vector](../the-storm/contracts/storm-account-login-vector.json)
  provides a synthetic key and exact output. Time fields use Unix seconds.
  Issue a random nonce and give the link at most ten minutes. Successful
  consumption creates a host-scoped, 30-day session and redirects to `/settings`.
- `PUT /internal/v1/players/{uuid}/settings` accepts a `Snapshot` and returns 204. A refused snapshot returns 400 with a `reason` that names the field or setting, never its value. Player IDs can be Floodgate IDs, which are not RFC 4122 UUIDs. Each entry has an authoritative available value or a player-readable
  unavailability reason. Send only `web: true` keys from the player-settings
  catalog. A missing key is unavailable. Send the full current snapshot on join
  and after changes, in order per player.
- `GET /internal/v1/changes?wait=30` returns a `ChangeBatch` with at most 50
  changes. `wait` accepts whole seconds from 0 to 30 and defaults to 0. Polling
  leaves changes pending. The oldest pending edit for each player and key is
  eligible first. Continue a full page with `wait=0&after=<last change UUID>`
  to reach independent edits even when older ones must wait. The cursor remains
  valid after acknowledgement. A malformed cursor returns 400. An unknown
  cursor returns 404 and the client can restart the scan. Restart without
  `after` when a page has fewer than 50 edits to pick up newly eligible writes.
  Apply each absolute value through its normal setting binding,
  and treat an already matching value as applied. A dropped connection can
  deliver the same request again.
- `POST /internal/v1/changes/{id}/ack` accepts an `Acknowledgement`. Respond
  with the authoritative value for an applied edit or a player-readable reason
  for a rejected edit. The endpoint returns 204 for success and exact retries,
  404 for an unknown ID, and 409 if the ID already has a different result.
  Acknowledging an older edit leaves any newer pending edit intact.
