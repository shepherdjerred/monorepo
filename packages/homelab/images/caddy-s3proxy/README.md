# caddy-s3proxy

Custom Caddy Docker image built with our permanent in-repo fork of
`lindenlab/caddy-s3-proxy` under [`plugin/`](./plugin/) (Apache-2.0, see
[`plugin/LICENSE`](./plugin/LICENSE)).

The Go module keeps `module github.com/lindenlab/caddy-s3-proxy` in
[`plugin/go.mod`](./plugin/go.mod) so existing Caddyfiles remain drop-in
compatible with `s3proxy` directives while compiling directly from the
monorepo via `xcaddy build --with github.com/lindenlab/caddy-s3-proxy=/tmp/caddy-s3-proxy`.

## Integrated changes in `plugin/s3proxy.go` and `plugin/handlers.go`

Compared to upstream `lindenlab/caddy-s3-proxy`, this fork integrates:

- **Native `HEAD` and `304`-on-index handling**: supports `HEAD` requests
  directly against S3 and preserves conditional cache validators (`ETag`,
  `Cache-Control`, `Date`, `Expires`, `Vary`, `Content-Location`,
  `Last-Modified`) when returning `304 Not Modified` for both direct objects
  and index lookups.
- **Byte-range responses (`206` + `Accept-Ranges: bytes`)**: returns
  `206 Partial Content` with `Content-Range` and `Accept-Ranges: bytes` for
  byte-range requests (required for Safari video playback and range downloads).
- **Deferred header flush and authoritative `Content-Length`**: explicitly
  sets `Content-Length` from S3 metadata and flushes response headers before
  `io.Copy` so Caddy's deferred headers are not bypassed and Cloudflare can
  serve byte ranges on large downloads.
- **Missing-directory `404.html` handling**: when `IndexNames` are configured
  and directory browsing is disabled, returns `404` (serving the configured
  `404.html` error page with proper `Content-Type` and empty body on `HEAD`)
  instead of `403` when every index candidate returns `NoSuchKey`/`NotFound`.

## Local development

Run the plugin Go unit tests:

```bash
go -C packages/homelab/images/caddy-s3proxy/plugin test -v ./...
```

Build the local `caddy-s3proxy:dev` image:

```bash
bun run --cwd packages/homelab docker:build:caddy-s3proxy
```
