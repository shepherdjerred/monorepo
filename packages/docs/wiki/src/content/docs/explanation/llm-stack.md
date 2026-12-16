---
title: LLM stack
description: One shared runtime that calls OpenAI, Anthropic, and Google directly, two native coding-agent exceptions, per-workload credentials with provider-side spend caps, and an observability boundary that puts full content in Tempo and a 365-day SeaweedFS archive read directly by Hub.
sidebar:
  order: 5
---

Ordinary model inference in the monorepo goes through AI SDK 7 and the shared
`@shepherdjerred/llm-runtime` package, which calls OpenAI, Anthropic, and
Google directly. Text, structured output, tools, embeddings, images,
model-controlled web search, and bounded decisions all use that runtime. Each
catalog model names one first-party provider route per endpoint, so there is no
upstream failover: a provider outage fails the call rather than silently serving
a different model.

No aggregating gateway sits in front of the providers. A gateway buys one key
and one bill. It also hides which provider served a call, puts a reseller
between the repository and each provider's spend controls, and makes every cost
figure a number someone else computed. Calling providers directly puts spend
containment where the money is charged: each provider's own project or
workspace caps. It also makes cost exact arithmetic on provider-reported tokens.

Claude Agent SDK and Codex SDK are the two exceptions. They are reserved for
general-purpose coding or computer-use agents where a model needs repository
and command tools. They run in process through their native SDKs; active
`claude` and `codex` subprocess integrations are forbidden.

## Repository-owned contracts

- `@shepherdjerred/llm-models` remains the language-neutral source of stable
  model IDs, capabilities, routes, lifecycle state, and canonical pricing.
- `@shepherdjerred/llm-runtime` resolves each model's native route, constructs
  the provider client, adds application and trace attribution, enables AI SDK
  telemetry, and accounts usage and catalog cost. It is the only place a
  provider SDK is constructed or a provider credential is read.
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
- A CI architecture check rejects agent frameworks (Mastra, VoltAgent), a
  model gateway (OpenRouter), provider SDKs and endpoints outside the runtime,
  provider credentials outside reviewed wiring paths, a deployed
  `ANTHROPIC_API_KEY`, and agent CLI subprocesses.

## Credentials and spend containment

Every workload and environment gets its own credential and its own provider
project or workspace, so one runaway feature exhausts its own cap and nothing
else. The three providers allow three different authentication models:

| Provider  | Production credential                       | Hard cap                              | Managed by                                                  |
| --------- | ------------------------------------------- | ------------------------------------- | ----------------------------------------------------------- |
| OpenAI    | Per-project service-account key             | Project spend limit, model allowlist  | OpenTofu (`openai`), applied by Delivery on a reviewed plan |
| Anthropic | Workload identity federation, no stored key | Workspace spend limit (Console)       | OpenTofu (`anthropic-federation`), operator-applied         |
| Google    | Service-account-bound Gemini API key        | AI Studio project spend cap (Console) | OpenTofu (`google`), operator-applied                       |

OpenAI has no federation, so production holds a static key there; OpenTofu
mints it and an operator hands it to 1Password. The operator-applied Google
and Anthropic stacks write their outputs into dedicated 1Password items
themselves, so applying them needs no handoff or follow-up commit. Anthropic federates: a pod presents a
projected Kubernetes service-account token, and the runtime exchanges it for a
short-lived access token. Federated workloads hold no Anthropic secret at all.
The runtime refuses to start a federated client when `ANTHROPIC_API_KEY` is
also set, because that key would silently outrank federation — the one way this
design could appear to work while not actually being federated.

Google was first planned on Vertex AI with federation, but Vertex has no
per-project spend cap; its only hard limits are request quotas, and a dollar cap
needs an enterprise subscription. The Gemini API has a per-project spend cap, at
the cost of a static key, which OpenTofu mints and binds to a per-workload
service account. A capped static key beat an uncapped federated identity.

CI and local development cannot federate, so they use static keys from
1Password for every provider. Provider-side caps are the backstop; the Prometheus
alerts below are the early warning. Rotation and the manual steps are in
[Rotate LLM provider credentials](/how-to/rotate-provider-credentials/).

## Observability boundary

Local OpenTelemetry is authoritative. Repository-owned `gen_ai.*` spans wrap
AI SDK, `runtime.decide()`, and native SDK spans. Spans carry the complete
prompt, question, response, and tool bodies.
[`LlmArchiveSpanProcessor`](https://github.com/shepherdjerred/monorepo/blob/main/packages/llm-observability/src/archive-span-processor.ts)
writes a copy of those `gen_ai.*` bodies to the private SeaweedFS LLM archive,
and each span carries its archive reference.

Content lives on the span because a trace without it cannot answer the
questions LLM traces exist for. Agent failures are semantic rather than
exceptional, so debugging one means reading the trajectory, and any downstream
eval or observability consumer needs the same content. An earlier design
stripped bodies from spans and kept them only in the archive; it made every
transcript read a two-store join and was reversed. The archive remains because
Tempo's retention is 30 days: it is the durable body record, not the only one.
Tempo's distributor attribute-size cap matches its 50 MB trace-size cap so
serialized messages and embedding vectors stay complete within accepted traces.
Raising the trace-size cap alone leaves Tempo's default 2 KiB attribute truncation
in place, which can cut a JSON body into an invalid string. The single-binary
Helm chart exposes that distributor setting through its configuration template.
After changing it, inspect a fresh trace and parse the complete body: existing
truncated records are not repaired by a configuration rollout.
Content is never redacted, including Discord data. Only credentials are
masked before export — secret-shaped keys, known secret env values, `Bearer`
tokens, and Discord webhook and invite URLs — by
[`redact.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/llm-observability/src/redact.ts),
so they stay out of every store.

Traces enter storage through [`alloy-gateway`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/observability/alloy-gateway.ts), an unprivileged Grafana Alloy
Deployment that receives OTLP/HTTP on port 4318 (`64 MiB` body cap) and batches
every span unconditionally into Tempo. Producers speak to one cluster-internal
gateway URL rather than holding storage endpoints directly. It is deliberately a
second Alloy release: the `alloy` app is a privileged, hostPID eBPF profiler
whose security boundary is having no ingress at all, and a trace gateway needs
the opposite shape. The gateway carries no Kubernetes RBAC and mounts no
service-account token: a network-facing pod that never calls the Kubernetes API
gets nothing to escalate with.

[Hub's `/traces` module](https://github.com/shepherdjerred/monorepo/tree/main/packages/alert-dashboard/src/modules/traces)
is the first-party trajectory viewer over Tempo and the SeaweedFS archive. It
replaces an earlier self-hosted Arize Phoenix deployment and its dedicated
PostgreSQL cluster. Phoenix required an explicit `alloy-gateway` tail-sampling
allowlist to bound database growth, dropped unlisted workloads, lost root spans
that finished more than two minutes before the first LLM call, and degraded
`runtime.decide()`, Claude Agent SDK, and Codex SDK attributes to raw JSON.
Reading Tempo directly for recent traces (`0–30` days) keeps complete
distributed waterfalls for every service with zero sampling split.

For traces older than Tempo's 30-day retention (`31–365` days), the
[`llm-archive-index`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/workflows/ops/llm-archive-index.ts)
Temporal schedule scans new `.json.gz` envelopes in `s3://llm-archive` every 15
minutes on `temporal-infra-worker` and pushes compact span metadata into Hub's
PostgreSQL archive index
([`PostgresLlmTraceArchiveStore`](https://github.com/shepherdjerred/monorepo/blob/main/packages/alert-dashboard/src/infrastructure/postgres-trace-archive-store.ts),
tables `archived_spans`, `archived_traces`, and `archive_watermarks` in
`alert-dashboard-postgresql`). Gunzipping multi-megabyte historical envelopes on
the 6 GiB worker keeps Hub's web pod lean; Hub hydrates individual S3 objects on
demand only when a user opens an archived trace, normalizing all four repository
span shapes through [`trajectory`](https://github.com/shepherdjerred/monorepo/tree/main/packages/llm-observability/src/trajectory).

Prometheus uses bounded service, workload, provider, model, outcome, token-type,
and cost-type labels. Trace, generation, session, and user IDs are never
labels. The direct providers, Claude Agent SDK, and Codex SDK share:

- `llm_requests_total`
- `llm_request_duration_seconds`
- `llm_tokens_total`

The `provider` label and the `gen_ai.system` span attribute both name the
provider that served the call, so the traces conform to the GenAI semantic
conventions.

`llm_cost_usd_total` is **not** shared. Both native SDKs bill against a
subscription rather than per call, so any figure they report is an
API-equivalent price rather than money that moved. They record tokens instead.

Providers return tokens, never dollars, so spend has two series that measure the
same money from opposite directions:

- **Live** — `llm_cost_usd_total{type="catalog"}`: the catalog price applied to
  provider-reported usage, per request, including cache reads and writes,
  service tier, and server-side tool calls. It moves within a scrape and carries
  workload labels, but it cannot see uninstrumented traffic (Codex, voice) or
  OpenAI's complimentary data-sharing tokens.
- **Billed** — `llm_billed_cost_usd{provider,account,window}` (`today`, `7d`,
  `mtd`) plus `llm_billed_key_cost_usd` and `llm_billed_key_tokens`: what
  OpenAI's Costs API and Anthropic's Cost Report + Usage Report say they will
  charge, per project/workspace and (for Anthropic) per API key, model, service
  tier, and context window (`0-200k` vs `200k-1M`), reconciled hourly by the
  `temporal-billing-worker`. It includes every org caller and is net of
  complimentary tokens, catching uninstrumented or newly created keys within an
  hour.
- **External attributed** — `llm_external_cost_usd_total` and
  `llm_external_tokens_total`: out-of-cluster paid API callers (Hermes sessions
  on `jobs`, local monorepo batch/CLI scripts via `@shepherdjerred/llm-runtime`)
  pushing workload-labeled counters to `alloy-gateway`'s tailnet metrics
  receiver (`otlp-metrics:4319`), distinct from subscription estimates in
  `ai_usage_*`. `LlmUnattributedBilledSpendHigh` alerts whenever 7-day
  provider-billed spend exceeds `llm_cost_usd_total` plus
  `llm_external_cost_usd_total` by more than `$25`, closing the attribution loop
  without introducing an aggregating proxy.

OpenAI's data-sharing program makes the two disagree on purpose: free tokens
count in the live series and are absent from the billed one, so billed sitting
below live is the program working. Billed above live means uninstrumented
traffic or a stale catalog price. The dashboard shows both side by side rather
than alerting on the gap, because the uninstrumented share makes any fixed
tolerance meaningless. Both series have their own daily ceilings, and a
staleness alert fires when the reconciliation stops succeeding. Google has no
spend API short of a Cloud Billing export to BigQuery, so it has no billed
series yet; its caps and Cloud Billing budget alerts cover it.

The billing worker is a single-purpose Activity Worker: it holds the OpenAI and
Anthropic organization admin keys and has Temporal, telemetry, and HTTPS egress,
but no flag-service reachability or Kubernetes service-account token. The admin keys
remain organization-wide at each provider despite that runtime isolation.

## Attribution

Spans carry who a call was made on behalf of, as a `(kind, id)` pair over
`discord_user`, `guild`, `tracked_player`, and `system`. A bare user ID would
not have fitted: match reviews are generated for a tracked player nobody asked
on behalf of, and scheduled reports run across players tracked
in different servers, so they belong to no single guild. Those workloads declare
`system` rather than borrowing an arbitrary user, which keeps unattributed spend
visible as unattributed rather than misfiled.

The attribution span must be _active_, not merely created. The runtime reads the
ambient span when it stamps a call's trace ID, so a call made outside one reaches
the provider with no trace ID, and its cost log can never be joined back to the
span naming the subject. This is why Scout's cost logs carried a null
trace ID before the call sites were wrapped: its `gen_ai.chat` spans were trace
roots with no enclosing application span.

The subject then travels through OpenTelemetry context onto each `gen_ai.*`
span. Attributes are not inherited down a trace and usage is recorded on those
spans rather than on the attribution span above them, so without that hop a
query grouping by subject and summing tokens would be reading two different
spans and would find nothing.

Because subject IDs are unbounded they stay span attributes and never become
metric labels. That choice sets the horizon on every per-subject question:

| Store                         | Retention | Answers                                   |
| ----------------------------- | --------- | ----------------------------------------- |
| Prometheus                    | 365 days  | per-feature cost                          |
| SeaweedFS + Hub archive index | 365 days  | prompt/response/tool bodies, trace lookup |
| Loki                          | 90 days   | per-call cost, generation ID              |
| Tempo                         | 30 days   | full traces, per-subject attribution      |

Tempo is the binding constraint, and Tempo additionally caps a metrics query at
a three-hour range. Per-subject spend is therefore a recent-window question
answered by a join rather than a long-range aggregate; see
[Attribute LLM spend](/how-to/attribute-llm-spend/). A durable per-user ledger
would need its own store, which is deliberately not built until a chargeback or
quota requirement justifies it.

Structured-output attempts have their own counter. Billed cost, billed OpenAI
tokens by service tier, and reconciliation freshness are gauges.
[`llm-billing`](https://github.com/shepherdjerred/monorepo/tree/main/packages/temporal/src/shared/llm-billing)
paginates `/v1/organization/usage/decisions` alongside
`/v1/organization/usage/completions`, summing daily token rows when a project
and model appear in both. Project IDs, generation IDs, user IDs, prompts, and
responses never become labels. The `ai_provider_errors_total` and
`ai_provider_issue_active` series predate the runtime and keep their names, so
their history stays continuous.

## Production acceptance

Pods reference the 1Password items that hold their provider credentials. A
workload whose OpenAI key has not been handed off, or whose `google` or
`anthropic-federation` stack has not been applied, waits on its missing Secret.
It never starts without a credential.

Repository configuration or a healthy pod is not production acceptance. A
provider path is accepted when the operator observes, for each provider and
endpoint type, the application span, provider child spans, Loki log, live cost,
body archive, and full-content Tempo record. Anthropic additionally needs the
exchange in the Console's workload-identity history across several token
rotations. That history is what proves federation rather than a stray key.
