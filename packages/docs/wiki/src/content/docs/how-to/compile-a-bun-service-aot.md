---
title: Compile a Bun service ahead of time (AOT)
description: Build a first-party Bun TypeScript service into a standalone AOT binary on debian:trixie-slim while preserving Errors stack traces, OTel gates, and image smoke checks.
---

Compile a first-party Bun service with `bun build --compile --aot` to ship a
single native executable on `debian:trixie-slim` with no Bun runtime or
`node_modules` in the final image.

## 1. Remove runtime source-directory assumptions

A compiled executable does not ship the source tree on disk. Replace any
`import.meta.dir`, `import.meta.dirname`, or `import.meta.url` reads that locate
static assets or data files with an environment-overridable path (defaulting to
`import.meta.dir` in development and `/usr/share/<service>/...` in the container).

## 2. Add a `--smoke` entrypoint flag

Add a `--smoke` flag handled before starting the HTTP server so the Docker
`smoke` stage can verify the compiled binary boots cleanly on
`debian:trixie-slim` without external dependencies.

## 3. Compile from the repository root (`/app`)

Invoke `bun build --compile --aot` from `/app` rather than `cd packages/<pkg>`
so stack traces emit repo-relative paths (`packages/<pkg>/src/...`) with no
`../../` traversal. `packages/errors` normalizes `/app/` prefixes so existing
issues do not split on cutover.

```dockerfile
FROM base AS build
# ... install closure and copy workspace sources ...
RUN cd packages/<pkg> && bun run build:client
RUN bun build --compile --aot --outfile=/out/<pkg> packages/<pkg>/src/server/index.ts

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/<pkg> /usr/local/bin/<pkg>
COPY --from=build /app/packages/<pkg>/dist/client/ /usr/share/<pkg>/client/
ARG VERSION=dev
ENV VERSION=${VERSION} \
    NODE_ENV=production \
    HOME=/tmp
USER 1000:1000
CMD ["/usr/local/bin/<pkg>"]

FROM runtime AS smoke
RUN /usr/local/bin/<pkg> --smoke

FROM runtime AS image
```

## 4. Verify locally before submitting

1. Run `bunx turbo run typecheck lint --filter=<pkg>`.
2. Run `bun run scripts/checks/platform-conventions/gate-otel.ts` (via
   `toolkit git-spice branch submit` gates) to confirm the OTel entry-point
   check recognizes the compiled binary.
3. Build the smoke target (`docker buildx build --target smoke ...`) and verify
   `/usr/local/bin/<pkg> --smoke` exits `0`.
4. After rollout, verify `0` restarts, `/healthz` returns `200`, and any error
   sent to `packages/errors` shows `packages/<pkg>/src/...` frames with
   `in_app: true`.
