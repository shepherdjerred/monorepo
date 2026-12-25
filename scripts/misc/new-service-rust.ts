import type { ResolvedServiceScaffoldSpec } from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import { rustConsoleClientFiles } from "./new-service/rust-client.ts";

/**
 * Rust runtime templates (`--runtime rust` for `web`, `worker`, `console`):
 * - Edition 2024, Axum 0.8, Tokio, `tracing-subscriber` JSON, `prometheus-client`,
 *   first-party Errors (`sentry` crate), `--smoke` CLI flag
 * - Strict Clippy deny lints (`unsafe_code`, `unwrap_used`, `expect_used`, `panic`)
 * - BuildKit sccache multi-stage Dockerfile + `debian:trixie-slim`
 * - `ci-tests.json` (`runner: "cargo"`) & `turbo.json` (`!target/**`)
 * - Optional Vite + React + TanStack Router + `console-ui` client for `--kind console`.
 */

const CATALOG = "catalog:";

export type RustDockerPins = {
  readonly syntax: string;
  readonly bunBase: string;
  readonly rustToolchain: string;
  readonly runtimeBase: string;
  readonly sccacheVersion: string;
  readonly sccacheSha256Amd64: string;
  readonly sccacheSha256Arm64: string;
};

function cargoToml({ name, errors }: ResolvedServiceScaffoldSpec): string {
  const sentryLine = errors
    ? '\nsentry = { version = "0.49.5", default-features = false, features = ["backtrace", "panic", "reqwest", "rustls", "tracing"] }'
    : "";
  return `[package]
name = "${name}"
version = "0.1.0"
edition = "2024"
rust-version = "1.85"
publish = false

[dependencies]
axum = "0.8"
prometheus-client = "0.26"
serde = { version = "1.0", features = ["derive"] }
serde_json = "1.0"${sentryLine}
tokio = { version = "1.43", features = ["macros", "net", "rt-multi-thread", "signal"] }
tower-http = { version = "0.7", features = ["fs", "trace"] }
tracing = "0.1"
tracing-subscriber = { version = "0.3", default-features = false, features = ["env-filter", "fmt", "json", "std"] }

[lints.rust]
unsafe_code = "deny"

[lints.clippy]
all = { level = "deny", priority = -1 }
unwrap_used = "deny"
expect_used = "deny"
panic = "deny"

[profile.release]
lto = "thin"
codegen-units = 1
debug = 1
strip = "none"
`;
}

function mainRs({
  name,
  kind,
  port,
  errors,
}: ResolvedServiceScaffoldSpec): string {
  const defaultPort = port ?? 7400;
  const sentryInit = errors
    ? `    let _guard = ["ERRORS_DSN", "BUGSINK_DSN"].into_iter().find_map(|key| std::env::var(key).ok().map(|dsn| dsn.trim().to_owned()).filter(|dsn| !dsn.is_empty())).map(|dsn| {
        sentry::init((
            dsn,
            sentry::ClientOptions {
                release: std::env::var("VERSION").ok().map(Into::into),
                environment: std::env::var("ENVIRONMENT").ok().map(Into::into),
                ..Default::default()
            },
        ))
    });\n`
    : "";
  const staticServing =
    kind === "console"
      ? `    let router = if let Ok(dir) = std::env::var("STATIC_DIR") {
        router.fallback_service(tower_http::services::ServeDir::new(dir))
    } else {
        router
    };\n`
      : "";
  const workerComment =
    kind === "worker"
      ? "    // Spawn background worker loop beside the health/metrics HTTP server.\n"
      : "";

  return `use std::net::SocketAddr;
use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use prometheus_client::encoding::text::encode;
use prometheus_client::metrics::counter::Counter;
use prometheus_client::registry::Registry;
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

struct AppState {
    registry: Registry,
    requests: Counter,
}

async fn healthz() -> &'static str {
    "ok"
}

async fn readyz() -> &'static str {
    "ok"
}

async fn metrics(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    state.requests.inc();
    let mut output = String::new();
    match encode(&mut output, &state.registry) {
        Ok(()) => (StatusCode::OK, output),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, String::from("encode error")),
    }
}

fn build_router(state: Arc<AppState>) -> Router {
    let router = Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/metrics", get(metrics))
        .with_state(state);
${staticServing}    router
}

fn run_smoke() -> Result<(), String> {
    let mut registry = Registry::default();
    let requests = Counter::default();
    registry.register("${name.replaceAll("-", "_")}_requests", "Total HTTP requests", requests.clone());
    let _router = build_router(Arc::new(AppState { registry, requests }));
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().any(|arg| arg == "--smoke") {
        run_smoke().map_err(std::io::Error::other)?;
        return Ok(());
    }

${sentryInit}    tracing_subscriber::fmt()
        .json()
        .with_env_filter(EnvFilter::from_default_env())
        .init();

    let mut registry = Registry::default();
    let requests = Counter::default();
    registry.register(
        "${name.replaceAll("-", "_")}_requests",
        "Total HTTP requests",
        requests.clone(),
    );
    let state = Arc::new(AppState { registry, requests });
    let app = build_router(state);

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(${String(defaultPort)});
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
${workerComment}    tracing::info!(service = "${name}", %addr, "listening");
    let listener = TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::run_smoke;

    #[test]
    fn smoke_check_succeeds() {
        assert!(run_smoke().is_ok());
    }
}
`;
}

function rustPackageJson(options: ResolvedServiceScaffoldSpec): string {
  const { name, title, kind } = options;
  if (kind === "console") {
    return `${JSON.stringify(
      {
        name: `@shepherdjerred/${name}`,
        version: "0.1.0",
        type: "module",
        private: true,
        description: title,
        exports: { "./*": "./client/*" },
        scripts: {
          build: "vite build",
          "build:client": "vite build",
          dev: "vite",
          test: "bun --no-install --bun vitest --config ../../vitest.config.ts run client && mise exec rust sccache -- cargo test --workspace --locked",
          "test:browser":
            "bun --no-install --bun vitest --config vitest.browser.config.ts run",
          "test:ci": "bun ../../scripts/ci/run-ci-test.ts",
          typecheck:
            "bun --no-install run tsrs --noEmit && mise exec rust sccache -- cargo check --workspace --all-targets --locked",
          lint: "oxlint-run . --max-warnings=0 && mise exec rust sccache -- cargo fmt --all -- --check && mise exec rust sccache -- cargo clippy --workspace --all-targets --locked -- -D warnings",
        },
        devDependencies: {
          "@shepherdjerred/console-client": "workspace:*",
          "@shepherdjerred/console-ui": "workspace:*",
          "@shepherdjerred/ops-model": "workspace:*",
          "@shepherdjerred/oxlint-config": "workspace:*",
          "@tanstack/react-query": CATALOG,
          "@tanstack/react-router": CATALOG,
          "@types/bun": "1.5.0",
          "@types/react": CATALOG,
          "@types/react-dom": CATALOG,
          "@vitejs/plugin-react": CATALOG,
          "@vitest/browser-playwright": "5.1.2",
          "@vitest/coverage-istanbul": CATALOG,
          "lucide-react": CATALOG,
          playwright: "1.65.2",
          react: CATALOG,
          "react-dom": CATALOG,
          tsrs: CATALOG,
          typescript: CATALOG,
          vite: CATALOG,
          vitest: CATALOG,
          zod: CATALOG,
        },
      },
      undefined,
      2,
    )}\n`;
  }
  return `${JSON.stringify(
    {
      name: `@shepherdjerred/${name}`,
      version: "0.1.0",
      type: "module",
      private: true,
      description: title,
      scripts: {
        build: "mise exec rust sccache -- cargo build --release --locked",
        test: "mise exec rust sccache -- cargo test --workspace --locked",
        "test:ci": "bun ../../scripts/ci/run-ci-test.ts",
        typecheck:
          "mise exec rust sccache -- cargo check --workspace --all-targets --locked",
        lint: "mise exec rust sccache -- cargo fmt --all -- --check && mise exec rust sccache -- cargo clippy --workspace --all-targets --locked -- -D warnings",
      },
    },
    undefined,
    2,
  )}\n`;
}

function rustCiTestsJson({ name, kind }: ResolvedServiceScaffoldSpec): string {
  const steps = [
    ...(kind === "console" ? [{ runner: "vitest", args: ["client"] }] : []),
    { runner: "cargo", args: ["--workspace", "--locked"] },
  ];
  return `${JSON.stringify(
    {
      $schema: "../../scripts/ci-tests.schema.json",
      package: `@shepherdjerred/${name}`,
      steps,
    },
    undefined,
    2,
  )}\n`;
}

const RUST_TURBO_JSON = `${JSON.stringify(
  {
    $schema: "https://turborepo.dev/schema.json",
    extends: ["//"],
    tasks: {
      build: {
        dependsOn: ["^build"],
        inputs: [
          "$TURBO_DEFAULT$",
          "!**/README.md",
          "!**/*.test.ts",
          "!**/*.test.tsx",
          "!target/**",
        ],
        outputs: ["dist/**"],
        passThroughEnv: ["MISE_DATA_DIR"],
      },
      typecheck: {
        dependsOn: ["^build", "^generate", "generate"],
        inputs: ["$TURBO_DEFAULT$", "!target/**"],
        passThroughEnv: [
          "MISE_DATA_DIR",
          "CARGO_PROFILE_DEV_DEBUG",
          "CARGO_PROFILE_TEST_DEBUG",
        ],
      },
      lint: {
        dependsOn: ["^build", "^generate", "generate"],
        inputs: ["$TURBO_DEFAULT$", "!target/**"],
        passThroughEnv: [
          "MISE_DATA_DIR",
          "CARGO_PROFILE_DEV_DEBUG",
          "CARGO_PROFILE_TEST_DEBUG",
        ],
      },
      test: {
        dependsOn: ["^build", "^generate", "generate"],
        env: ["NODE_ENV"],
        inputs: [
          "$TURBO_DEFAULT$",
          "$TURBO_ROOT$/vitest.config.ts",
          "!target/**",
        ],
        passThroughEnv: [
          "MISE_DATA_DIR",
          "CARGO_PROFILE_DEV_DEBUG",
          "CARGO_PROFILE_TEST_DEBUG",
        ],
      },
      "test:ci": {
        passThroughEnv: [
          "$TURBO_EXTENDS$",
          "CARGO_PROFILE_DEV_DEBUG",
          "CARGO_PROFILE_TEST_DEBUG",
        ],
      },
    },
  },
  undefined,
  2,
)}\n`;

export function rustDockerfile(
  options: ResolvedServiceScaffoldSpec,
  pins: RustDockerPins,
): string {
  const { name, kind, port } = options;
  const serverPort = port ?? 7400;
  const clientStages =
    kind === "console"
      ? `${pins.bunBase}
WORKDIR /app

FROM base AS manifests
COPY --parents \\
  package.json bun.lock patches/ scripts/package.json \\
  packages/*/package.json packages/*/packages/*/package.json \\
  packages/docs/wiki/package.json \\
  packages/homelab/src/cdk8s/package.json \\
  packages/homelab/src/helm-types/package.json \\
  /workspace/
COPY --parents \\
  ci/scripts/images/workspace-manifests.ts \\
  ci/scripts/images/install-projection/install-projection.ts \\
  ci/scripts/selectors/select-image-targets-workspaces.ts \\
  packages/ops-model/src/images/image-selection-lockfile.ts \\
  /tools/
RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure \\
  '@shepherdjerred/${name}'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/${name}'

FROM deps AS client-build
ARG VERSION=dev
ENV VITE_RELEASE=\${VERSION}
COPY --parents \\
  tsconfig.base.json \\
  packages/${name}/package.json \\
  packages/${name}/tsconfig.json \\
  packages/${name}/vite.config.ts \\
  packages/${name}/index.html \\
  packages/${name}/client \\
  packages/console-client \\
  packages/console-ui \\
  packages/ops-model \\
  ./
RUN cd packages/${name} && bun run build:client

`
      : "";
  const clientCopy =
    kind === "console"
      ? `COPY --from=client-build /app/packages/${name}/dist/client /usr/share/${name}/client\n`
      : "";
  const staticEnv =
    kind === "console" ? `    STATIC_DIR=/usr/share/${name}/client \\\n` : "";

  return `${pins.syntax}
${clientStages}${pins.rustToolchain}
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG TARGETARCH
ARG SCCACHE_VERSION=${pins.sccacheVersion}
ARG SCCACHE_SHA256_AMD64=${pins.sccacheSha256Amd64}
ARG SCCACHE_SHA256_ARM64=${pins.sccacheSha256Arm64}
RUN set -eu; \\
    arch="\${TARGETARCH:-$(dpkg --print-architecture)}"; \\
    case "$arch" in \\
      amd64) triple="x86_64-unknown-linux-musl"; sha256="\${SCCACHE_SHA256_AMD64}" ;; \\
      arm64) triple="aarch64-unknown-linux-musl"; sha256="\${SCCACHE_SHA256_ARM64}" ;; \\
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \\
    esac; \\
    archive="sccache-v\${SCCACHE_VERSION}-\${triple}.tar.gz"; \\
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 \\
      "https://github.com/mozilla/sccache/releases/download/v\${SCCACHE_VERSION}/\${archive}" \\
      -o "/tmp/\${archive}"; \\
    echo "\${sha256}  /tmp/\${archive}" | sha256sum -c -; \\
    tar -xzf "/tmp/\${archive}" -C /tmp; \\
    install -D -m 0755 "/tmp/sccache-v\${SCCACHE_VERSION}-\${triple}/sccache" /usr/local/bin/sccache; \\
    rm -rf "/tmp/\${archive}" "/tmp/sccache-v\${SCCACHE_VERSION}-\${triple}"
ENV RUSTC_WRAPPER=/usr/local/bin/sccache \\
    CC="/usr/local/bin/sccache cc" \\
    CXX="/usr/local/bin/sccache c++" \\
    CARGO_INCREMENTAL=0 \\
    SCCACHE_DIR=/var/cache/sccache

FROM rust-toolchain AS rust-build
WORKDIR /src/packages/${name}
COPY packages/${name}/Cargo.toml ./
COPY packages/${name}/src ./src
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry,sharing=locked \\
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git,sharing=locked \\
    --mount=type=cache,id=sccache-rust,target=/var/cache/sccache,sharing=shared \\
    cargo build --release --bin ${name} \\
    && sccache --show-stats

${pins.runtimeBase}
COPY --from=rust-build /src/packages/${name}/target/release/${name} /usr/local/bin/${name}
COPY --from=rust-build /etc/ssl/certs/ /etc/ssl/certs/
${clientCopy}ARG VERSION=dev
ENV VERSION=\${VERSION} \\
${staticEnv}    PORT=${String(serverPort)} \\
    HOME=/tmp
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE ${String(serverPort)}
USER 1000:1000
CMD ["/usr/local/bin/${name}"]

FROM runtime AS smoke
RUN /usr/local/bin/${name} --smoke

FROM runtime AS image
`;
}

export function rustServiceFiles(
  options: ResolvedServiceScaffoldSpec,
  pins: RustDockerPins,
): Readonly<Record<string, string>> {
  const base = `packages/${options.name}`;
  return {
    [`${base}/package.json`]: rustPackageJson(options),
    [`${base}/Cargo.toml`]: cargoToml(options),
    [`${base}/ci-tests.json`]: rustCiTestsJson(options),
    [`${base}/turbo.json`]: RUST_TURBO_JSON,
    [`${base}/Dockerfile`]: rustDockerfile(options, pins),
    [`${base}/src/main.rs`]: mainRs(options),
    ...(options.kind === "console" ? rustConsoleClientFiles(options) : {}),
  };
}
