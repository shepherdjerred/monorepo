---
title: LLM stack
description: A unified first-party Rust gateway for API reverse proxying and subscription CLI observation, backed by PostgreSQL, SeaweedFS archive storage, Tempo, Prometheus, and Hub's /llm console.
sidebar:
  order: 5
---

Model inference across the monorepo routes through `@shepherdjerred/llm-runtime`
and the first-party Rust `llm-gateway` service (`packages/llm-gateway`). Both
paid API calls and opt-in workstation coding-agent sessions land in one policy,
archive, and telemetry pipeline while keeping first-party provider contracts and
catalog pricing.

Earlier versions of this stack rejected any gateway because third-party
aggregators such as OpenRouter hide upstream routing, sit between the repository
and provider spend limits, and bill opaque reseller margins. Owning the gateway
keeps direct provider relationships and exact `@shepherdjerred/llm-models`
catalog pricing while adding centralized virtual keys, budgets, kill switches,
and uniform observability for both API and subscription traffic.

Claude Agent SDK and Codex SDK remain the two in-process exceptions for
general-purpose coding and computer-use agents that need repository and command
tools. Active `claude` and `codex` subprocess integrations remain forbidden.

## Unified gateway architecture

`packages/llm-gateway` runs as a two-replica Deployment in the `llm-gateway`
namespace with no mounted Kubernetes service-account token
(`packages/homelab/src/cdk8s/src/resources/llm-gateway/index.ts`). It exposes
two distinct data planes in one binary (`packages/llm-gateway/src/main.rs`):

```mermaid
flowchart LR
  accTitle: Unified LLM gateway architecture
  accDescr: Workloads call the reverse proxy on port 7480 while opt-in workstation coding CLIs route through the name-constrained CONNECT proxy on port 8080; both write to PostgreSQL, SeaweedFS llm-archive, alloy-gateway OTLP, and Prometheus, managed from Hub /llm.

  W[Workloads via llm-runtime] -->|HTTP/WS :7480| RP[llm-gateway Reverse Proxy]
  CLI[Workstation CLIs via toolkit llm proxy] -->|CONNECT :8080| CP[llm-gateway MITM Proxy]

  RP --> UP[OpenAI / Anthropic / Google / Groq]
  CP --> SUB[5 Subscription Hosts]

  RP --> PG[(PostgreSQL Policy & Trace Index)]
  CP --> PG
  RP --> S3[(SeaweedFS llm-archive)]
  CP --> S3
  RP --> OTLP[alloy-gateway :4318 -> Tempo]
  CP --> OTLP
  RP --> PROM[Prometheus /metrics]
  CP --> PROM

  HUB[Hub /llm Console] -->|Admin API :7480| RP
  HUB --> S3
  HUB --> OTLP
```

### Reverse proxy and admin API (`:7480`)

The HTTP listener serves provider-shaped reverse proxy routes (`/openai/*`,
including `/openai/v1/realtime` WebSockets, `/anthropic/*`, `/google/*`, and
`/groq/*`), `/v1/*` routes that find the provider from the model, the bearer-authenticated `/admin/v1/*` control API, `/ca.pem`,
`/metrics`, `/healthz`, and `/readyz`
(`packages/llm-gateway/src/reverse_proxy.rs`,
`packages/llm-gateway/src/admin.rs`).

Workloads authenticate with SHA-256-hashed virtual keys (`gw_*`) rather than
raw provider credentials. Before forwarding a request, the policy engine checks
kill switches, resolves logical model aliases, verifies provider and model
allowlists, evaluates daily/weekly/monthly USD budgets, and applies sliding
RPM/TPM limits (`packages/llm-gateway/src/policy.rs`). An alias can list fallback
targets for a provider that fails; each is checked like a model named directly
(`packages/llm-gateway/src/reverse_proxy/routing.rs`). Responses stream back
to the caller while a bounded tee captures usage and payload metadata
asynchronously.

### Subscription CONNECT proxy (`:8080`)

Workstation coding-agent CLIs authenticate against consumer subscriptions rather
than API keys, so they cannot route through a standard reverse proxy. Port
`:8080` runs a TLS-terminating HTTP `CONNECT` proxy exposed on the tailnet as
`llm-proxy` (`packages/llm-gateway/src/connect.rs`).

Its certificate authority carries an X.509 `NameConstraints` extension limited
to subscription hosts. The proxy can decrypt six of them
(`packages/llm-gateway/src/tls.rs`):

| Host                                | Parser   | Traffic observed      |
| ----------------------------------- | -------- | --------------------- |
| `api.anthropic.com`                 | `claude` | HTTP / SSE            |
| `chatgpt.com`                       | `codex`  | HTTP / SSE, WebSocket |
| `daily-cloudcode-pa.googleapis.com` | `agy`    | HTTP / SSE            |
| `cli-chat-proxy.grok.com`           | `grok`   | HTTP / SSE            |
| `api.meta.ai`                       | `muse`   | HTTP / SSE            |
| `api2.cursor.sh`                    | `cursor` | Connect / gRPC calls  |

The current CA predates `api2.cursor.sh` and does not permit it. The proxy
tunnels a host that its CA does not permit, so Grok Build keeps working. The host
is also on the passthrough list from the start. A CA that covers it can therefore
be deployed first, and interception starts when an operator removes the entry,
after every workstation trusts that CA. That host's payloads have no published
schema. Its streaming calls are therefore recorded without a model, usage or price.

An operator can also pass a listed host through unread, without a deploy, when a
CLI update breaks under interception (`packages/llm-gateway/README.md`).

Connections to any other host tunnel opaquely over raw TCP without TLS
termination. Because the CA is name-constrained, a compromised CA key cannot
forge certificates for unrelated sites. Dedicated parsers extract token usage,
turns, and rolling subscription quota windows from each protocol
(`packages/llm-gateway/src/parsers/mod.rs`).

### Workstation routing

Workstation interception is scoped to the coding CLIs and never installs the gateway CA into the
OS trust store. `toolkit llm proxy` (`packages/toolkit/README.md`) downloads
`/ca.pem` into `~/.toolkit/llm-gateway/`, composes a scoped `ca-bundle.pem`
with the host's root certificates, and injects proxy and CA environment
variables only for supported CLI wrappers. The dotfiles enable it on new
workstations; `toolkit llm proxy disable` turns it off, and
`LLM_GATEWAY_PROXY_URL` overrides it for one shell. One CLI is not covered on
macOS and Windows: `ant` goes direct, because its Go runtime accepts extra roots
there only from the OS trust store.

Direct launches use the workstation's existing provider subscription outside
gateway tracing and spend attribution. [Launch a coding agent during a gateway outage](/how-to/launch-an-agent-during-a-gateway-outage/).

### In-cluster coding agents

The Temporal agent runner reaches both data planes from inside the cluster
(`packages/temporal/src/lib/agent-runner/llm-gateway-route.ts`). API-billed
Codex SDK turns use the worker's gateway virtual key through a custom
Responses-API model provider pointed at `/openai/v1`, tagged
`X-LLM-Caller: temporal-agent-runner` and an `X-LLM-Workload` per job; the
built-in provider's `openai_base_url` would first retry a WebSocket upgrade the
reverse proxy does not serve. The provider subprocess therefore holds a revocable,
budgeted virtual key rather than an OpenAI project key. Durable Claude and Codex
chats keep their subscription logins and send HTTPS through `llm-proxy` as host
`temporal-agent-runner`, trusting the public CA pinned in
`resources/llm-gateway/public-ca.pem`; the 1Password item holding the CA also
holds its signing key, so it is never synced into a client namespace. The
agent worker's uid firewall admits the provider uid to the proxy Service only,
by conntrack's pre-DNAT destination, while the port stays closed elsewhere.

Arcade's Codex goal worker uses the same proxy as host `arcade`. In both pods
the route arrives as `AGENT_LLM_PROXY_URL` and `AGENT_LLM_PROXY_CA_FILE`, which
the application turns into `HTTPS_PROXY` and CA variables for the CLI child
only. A proxy outage therefore stops coding-agent turns without touching the
pod's own HTTPS, such as Arcade's Discord traffic.

### Dedicated PostgreSQL store

Following the [one PostgreSQL cluster per application](/explanation/homelab/one-postgresql-per-app/)
boundary, `llm-gateway` owns a dedicated PostgreSQL database
(`packages/llm-gateway/migrations/0001_init.sql`). It stores virtual keys,
budgets, spend events, model aliases, kill switches, provider priorities,
subscription quota snapshots, and the `trace_archive_index` table.

## Repository-owned contracts

- `@shepherdjerred/llm-models` remains the language-neutral source of stable
  model IDs, capabilities, native provider routes, lifecycle state, and
  canonical pricing.
- `@shepherdjerred/llm-runtime` constructs every provider client, propagates
  trace context, enables AI SDK telemetry, and accounts usage and catalog cost.
  When `LLM_GATEWAY_URL` and `LLM_GATEWAY_API_KEY` are set, it routes OpenAI
  (`/openai/v1`), Anthropic (`/anthropic/v1`), and Google (`/google/v1beta`)
  calls through `llm-gateway` and attaches `X-LLM-Caller` from
  `LLM_GATEWAY_CALLER` (`packages/llm-runtime/src/gateway.ts`,
  `packages/llm-runtime/src/credentials.ts`). When those variables are absent,
  it calls providers directly.
- `generateValidatedObject` is the shared generative structured-output
  primitive. It uses a strict Zod-backed object output, retries transport
  failures separately from bounded semantic repair, and never extracts JSON from
  prose.
- [`runtime.decide()`](https://github.com/shepherdjerred/monorepo/blob/main/packages/llm-runtime/src/runtime.ts)
  calls OpenAI's `POST /v1/decisions` on `gpt-6-luna` for bounded predicate,
  choice, and score judgments, returning calibrated probabilities at `$0`
  output-token pricing.
- Scout and Discord Plays Pokemon keep their existing project-specific eval
  corpora and comparison processes. There is no generic eval framework.
- A CI architecture check rejects agent frameworks (Mastra, VoltAgent),
  third-party model resellers (OpenRouter), provider SDKs and endpoints outside
  the runtime, provider credentials outside reviewed wiring paths, a deployed
  `ANTHROPIC_API_KEY` on federated workloads, and agent CLI subprocesses.

## Credentials and spend containment

Spend containment operates at two layers. First, workloads in gateway mode hold
only a scoped virtual key with its own provider allowlist, model allowlist,
RPM/TPM limits, USD budgets, and instant kill-switch target; they never receive
raw upstream provider keys. Second, the gateway's own upstream keys and
direct-mode workloads remain bounded by each provider's native project or
workspace spend caps:

| Provider  | Production credential                      | Hard cap                              | Managed by                                                  |
| --------- | ------------------------------------------ | ------------------------------------- | ----------------------------------------------------------- |
| OpenAI    | Per-project service-account key            | Project spend limit, model allowlist  | OpenTofu (`openai`), applied by Delivery on a reviewed plan |
| Anthropic | Workload identity federation or scoped key | Workspace spend limit (Console)       | OpenTofu (`anthropic-federation` / `anthropic`)             |
| Google    | Service-account-bound Gemini API key       | AI Studio project spend cap (Console) | OpenTofu (`google`), operator-applied                       |

The gateway uses a dedicated `llm-gateway` OpenAI project and Anthropic
workspace. OpenAI's organization and gateway project each have a declared
$200 monthly hard limit. The Anthropic workspace inherits the declared $200
monthly organization limit.

OpenAI has no federation, so production holds a static key minted by OpenTofu
and handed off to 1Password. The operator-applied Google and Anthropic stacks
write their outputs into dedicated 1Password items directly. Direct-mode
Anthropic workloads federate by exchanging a projected Kubernetes
service-account token for a short-lived access token and refuse to start if
`ANTHROPIC_API_KEY` is also present, because a static key would silently
outrank federation in the Anthropic SDK.

Google uses the Gemini API rather than Vertex AI because Vertex offers no
per-project dollar cap without an enterprise contract; a capped static key beat
an uncapped federated identity. CI and local development cannot federate, so
they use static keys or gateway virtual keys from 1Password. Rotation
procedures live in [Rotate LLM provider credentials](/how-to/rotate-provider-credentials/).

## Observability boundary

Local OpenTelemetry is authoritative. Both `llm-gateway`
(`packages/llm-gateway/src/otel.rs`) and `@shepherdjerred/llm-runtime` emit
canonical `gen_ai.*` spans carrying complete prompt, response, and tool bodies
after credential redaction.

### Traces and body archival

`llm-gateway` exports OTLP/HTTP JSON spans to `alloy-gateway:4318`
(`/v1/traces`), preserving incoming W3C `traceparent` headers so gateway spans
attach directly under caller traces. In parallel,
`packages/llm-gateway/src/archive.rs` redacts secrets, gzips each full turn
envelope to `s3://llm-archive`
(`llm-archive/v1/YYYY/MM/DD/<trace_id>/<span_id>.json.gz`), and records its
pointer in PostgreSQL `trace_archive_index`.

Content lives on the span because agent failures are semantic rather than
exceptional; debugging a bad turn requires reading the full trajectory without a
mandatory two-store join. Tempo retains traces for 30 days with a 50 MB
trace-size and attribute-size cap so serialized messages stay intact.
SeaweedFS `llm-archive` holds the durable 365-day body record written by
`llm-gateway`.

Only credentials are masked before export — secret-shaped keys, configured
secret values, `Bearer` tokens, and Discord webhook or invite URLs
(`packages/llm-gateway/src/redact.rs`,
[`redact.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/llm-observability/src/redact.ts)).

Traces enter storage through
[`alloy-gateway`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/observability/alloy-gateway.ts),
an unprivileged Grafana Alloy Deployment on port `4318` (`64 MiB` body cap)
with no Kubernetes RBAC and no service-account token. It is separated from the
privileged eBPF profiler `alloy` so a network-facing trace collector carries
nothing to escalate with.

### Hub `/llm` console

[Hub](/explanation/homelab/hub/) hosts the first-party LLM control plane and
trajectory viewer under `/llm` (`packages/alert-dashboard/src/modules/llm/`),
talking to `llm-gateway`'s admin API, Tempo, and `s3://llm-archive`:

- `/llm` — requests, cost, cache rate and latency for the chosen range, the
  largest sessions, live subscription quota windows, provider priority ordering,
  and the Herdr Auto-Pick harness recommendation.
- `/llm/traces` — requests grouped by session or as a flat list. The inspector
  steps through a session's turns and shows the conversation, a cost receipt,
  the span waterfall, and the redacted payloads from Tempo and SeaweedFS.
- `/llm/spend` — API cash, plan use at API prices, provider plans and credits,
  daily charts, spend by any dimension, and the gateway's record against each
  provider's bill. It also replaces the former `/ai` page, which redirects here.
- `/llm/policies` — virtual keys with their budgets and rate limits, shared
  budgets, model aliases with ordered fallbacks, scoped kill switches, and the
  policy change log.
- `/llm/models` — the model catalog with prices and 30-day use, and the model
  names that the catalog lacks.
- `/llm/fleet` — each workstation's proxy, certificate and toolkit version, its
  last traffic per harness, and the quota windows it last read.

The filters and the range stay in the URL from page to page. Models and fleet
always cover the last 30 days. The console shows a value that the gateway did not
report as unknown, never as zero.

### Prometheus metrics and spend reconciliation

Prometheus metrics use strictly bounded labels (`provider`, `model`,
`billing_mode`, `caller`, `status`, `token_type`, `host`, `window_id`,
`reason`, `scope`, `period`, `tier`, `from_provider`,
`to_provider`, `outcome`). `model`, `caller` and `tier` each keep 256 distinct values per
process and report the rest as `other`. Trace IDs, session IDs, user IDs, prompts, and responses never
become labels.

`llm-gateway` exposes these families on `/metrics`
(`packages/llm-gateway/src/metrics.rs`):

- `gateway_llm_requests_total`
- `gateway_llm_request_duration_seconds`
- `gateway_llm_tokens_total`
- `gateway_llm_cost_usd_total`
- `gateway_subscription_quota_used_ratio`
- `gateway_subscription_quota_reset_timestamp_seconds`
- `gateway_budget_rejected_total` — `reason` is `budget_daily`,
  `budget_weekly` or `budget_monthly` for a virtual key's own budget,
  `budget_provider` or `budget_global` for one shared by all keys, or
  `rpm_limit`, `tpm_limit`, `kill_switch`, `provider_denied`, `model_denied`,
  `key_disabled`, `key_expired` or `request_too_large`
- `gateway_budget_soft_limit_exceeded_total` — `scope` is `virtual_key`,
  `provider` or `global`
- `gateway_llm_ttft_seconds` — streamed responses only
- `gateway_llm_unpriced_requests_total` — requests that should have a cost and
  have none
- `gateway_llm_tier_rate_missing_total` — requests priced at the standard rate
  because the catalog has no multiplier for their service tier
- `gateway_fallback_attempts_total` — fallback targets considered, by
  `from_provider`, `to_provider`, `reason` the request moved on (`http_503`,
  `unreachable`, `circuit_open`, `unsupported`, ...) and `outcome` (`served`, `failed`, `denied`,
  `unsupported`, `circuit_open`)
- `gateway_antigravity_quota_responses_total`

Runtime and native SDK callers also expose `llm_requests_total`,
`llm_request_duration_seconds`, and `llm_tokens_total`. Cash spend is tracked
from two complementary directions:

- **Live** — `gateway_llm_cost_usd_total{billing_mode="api"}` and runtime
  `llm_cost_usd_total{type="catalog"}`: catalog pricing applied immediately to
  provider-reported usage, including cache reads/writes and service tier.
  Subscription turns (`billing_mode="subscription"`) record tokens and
  API-equivalent value separately rather than mixing with cash charges.
- **Billed** — `llm_billed_cost_usd{provider,account,window}` (`today`, `7d`,
  `mtd`) plus `llm_billed_key_cost_usd` and `llm_billed_key_tokens`: hourly
  reconciliation from OpenAI's Costs/Usage APIs and Anthropic's Cost and Usage
  Reports by `temporal-billing-worker`, catching uninstrumented org keys and
  netting out OpenAI complimentary data-sharing tokens.
- **External attributed** — `llm_external_cost_usd_total` and
  `llm_external_tokens_total`: out-of-cluster paid API callers not yet routed
  through `llm-gateway`, pushed to `alloy-gateway`'s tailnet metrics receiver
  (`otlp-metrics:4319`).

OpenAI's data-sharing program makes live exceed billed on purpose; billed above
live signals unrouted traffic or stale catalog pricing. Google has no spend API
outside Cloud Billing exports, so AI Studio caps and Cloud Billing budgets
cover it. The `temporal-billing-worker` stays isolated as a single-purpose
Activity Worker with no Kubernetes service-account token.

## Attribution

Attribution answers two distinct questions: which workload made a call, and
which person or entity the call served.

- **Workload and billing mode** travel with every gateway turn. Reverse-proxy
  calls inherit their virtual key's `name`, `workload`, and `owner`, enriched
  with `X-LLM-Caller` (from `LLM_GATEWAY_CALLER`), `x-llm-workload`,
  `x-llm-host`, and `x-llm-session-id` headers, and record `billing_mode="api"`.
  Intercepted CLI calls record `billing_mode="subscription"` with the CLI
  parser name and `x-gateway-host` / proxy-auth host tag.
- **Subject identity** stays a `(kind, id)` span attribute over `discord_user`,
  `scout_user`, `guild`, `tracked_player`, and `system`, propagated through OpenTelemetry
  context and `x-llm-subject-kind` / `x-llm-subject-id` headers. Workloads
  without a human requester declare `system` so background spend stays visibly
  separated.

Because subject IDs are unbounded they never become Prometheus labels. Store
retention therefore defines the horizon for each query:

| Store                                  | Retention | Answers                                                 |
| -------------------------------------- | --------- | ------------------------------------------------------- |
| Prometheus                             | 365 days  | per-caller and per-feature cost, latency, quota ratios  |
| PostgreSQL (`llm-gateway`) + SeaweedFS | 365 days  | gateway spend ledger, trace index, full redacted bodies |
| Loki                                   | 90 days   | per-call runtime cost logs, generation IDs              |
| Tempo                                  | 30 days   | full distributed waterfalls, per-subject attribution    |

Tempo caps metrics queries at three hours, so multi-day per-subject spend uses
a trace-ID join; see [Attribute LLM spend](/how-to/attribute-llm-spend/).

## Production acceptance

Workloads referencing 1Password-backed credentials wait on missing Secrets
rather than starting unconfigured. A healthy pod is not production acceptance:
a path is accepted only when an operator observes virtual key or federation
enforcement, the distributed `gen_ai.*` trace in Tempo and Hub `/llm/traces`,
the archived `.json.gz` body in `s3://llm-archive`, and live Prometheus series.
For federated Anthropic workloads, acceptance additionally requires verified
token-exchange entries across rotations in the Claude Console.
