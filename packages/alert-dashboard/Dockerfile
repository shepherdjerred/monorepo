# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

# ── manifests: the install closure's manifests and projected lockfile ───────
# Every manifest, bun.lock and patch reaches this cheap stage; installs copy only
# its output (the closure's manifests plus root package.json, bun.lock and
# patches projected onto the closure), so a change outside the closure keeps
# their cache keys and layers.
FROM base AS manifests
COPY --parents \
  package.json bun.lock patches/ scripts/package.json \
  packages/*/package.json packages/*/packages/*/package.json \
  packages/docs/wiki/package.json \
  packages/homelab/images/caddy-s3proxy/plugin/package.json \
  packages/homelab/src/cdk8s/package.json \
  packages/homelab/src/helm-types/package.json \
  packages/homelab/src/talos/seccomp/package.json \
  /workspace/
COPY --parents \
  ci/scripts/images/workspace-manifests.ts \
  ci/scripts/images/install-projection/install-projection.ts \
  ci/scripts/selectors/select-image-targets-workspaces.ts \
  packages/ops-model/src/images/image-selection-lockfile.ts \
  /tools/
RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure \
  '@shepherdjerred/alert-dashboard'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/alert-dashboard'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS sources
# The workspace packages below export TypeScript source. Vite follows their
# export maps and bundles console-client and console-ui into the browser app.
# The bundle includes Incidents and Security pages, so generate their Prisma
# clients here before compiling the server AOT binary.
COPY --parents \
  tsconfig.base.json \
  packages/agent-identity \
  packages/agents \
  packages/alert-dashboard \
  packages/browser \
  packages/console-client \
  packages/console-server \
  packages/errors-config \
  packages/console-ui \
  packages/incidents \
  packages/mail/src/sender \
  packages/mail/src/shared \
  packages/merge \
  packages/security \
  packages/oxlint-config \
  packages/experiments \
  packages/flags \
  packages/loaded \
  packages/ops-model \
  packages/ops-clients \
  packages/prisma-migrator \
  packages/llm-observability \
  packages/llm-models \
  packages/s3-signed-request \
  packages/config \
  packages/feature-flags \
  ./
RUN cd packages/incidents && CHECKPOINT_DISABLE=1 bun run generate
RUN cd packages/security && CHECKPOINT_DISABLE=1 bun run generate
RUN cd packages/alert-dashboard && CHECKPOINT_DISABLE=1 bun run generate

FROM sources AS build
RUN bun build --compile --aot --outfile=/out/alert-dashboard packages/alert-dashboard/src/server/index.ts

FROM sources AS client-build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/alert-dashboard && bun run build

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/alert-dashboard /usr/local/bin/alert-dashboard
COPY --from=build /etc/ssl/certs/ /etc/ssl/certs/
COPY --from=client-build /app/packages/alert-dashboard/dist/client/ /usr/share/alert-dashboard/client/
COPY --from=build /app/packages/alert-dashboard/prisma/migrations/ /usr/share/alert-dashboard/prisma/migrations/
COPY --from=build /app/packages/incidents/prisma/migrations/ /usr/share/alert-dashboard/incidents/prisma/migrations/
COPY --from=build /app/packages/security/prisma/migrations/ /usr/share/alert-dashboard/security/prisma/migrations/
COPY --from=build /app/packages/merge/src/*.sql /usr/share/alert-dashboard/merge/migrations/
ARG VERSION=dev
ENV VERSION=${VERSION} \
    NODE_ENV=production \
    HOME=/tmp \
    ALERT_DASHBOARD_CLIENT_ROOT=/usr/share/alert-dashboard/client \
    ALERT_DASHBOARD_MIGRATIONS_DIR=/usr/share/alert-dashboard/prisma/migrations \
    INCIDENTS_MIGRATIONS_DIR=/usr/share/alert-dashboard/incidents/prisma/migrations \
    SECURITY_MIGRATIONS_DIR=/usr/share/alert-dashboard/security/prisma/migrations \
    MERGE_MIGRATIONS_DIR=/usr/share/alert-dashboard/merge/migrations
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7341
USER 1000:1000
CMD ["/usr/local/bin/alert-dashboard"]

FROM runtime AS smoke
RUN /usr/local/bin/alert-dashboard --smoke

FROM runtime AS image
