# storm-brain

The content-screening and ticket service for The Storm. The Paper plugin
holds player publications while `POST /v1/moderate` checks them with OpenAI's
dedicated Moderation API and OpenAI's Decisions API (`runtime.decide()`) through
`@shepherdjerred/llm-runtime`. The shared runtime owns the authenticated
transport, bounded timeout and score validation; this service owns the content
policy and contextual advertising/ambiguity checks.
The agent calls `POST /v1/triage` for tickets. Unscreened Global chat retains the
existing prefilters and `/v1/classify` (also backed by OpenAI's Decisions API)
until content screening is enabled; screened publications bypass that legacy
enforcement.

## Contract

Schemas live in [`src/schemas.ts`](src/schemas.ts) and mirror the plugin's
`agent.app` records field for field. Requests and responses are strict:
unknown keys fail with 400 so plugin/brain version skew surfaces loudly.

- `POST /v1/classify` — `{ player, lines }` → `{ offense | null,
  confidence, label, reasoning, model, costMicros }`
- `POST /v1/moderate` — the versioned
  [content contract](contracts/content-moderation.json). Every text window is
  screened with its visible author name, including ordinary messages without caps
  or links. A promotional display name also receives contextual review. Author
  screening preserves the complete allowed message body. Responses include
  the publication decision, category scores, model identifiers and actual contextual
  cost. Provider errors never become approvals. Native gameplay violence is judged
  in context, and a link alone is not advertising. Profanity, banter, venting,
  quotes and fiction are allowed; only clearly hostile content (slurs, abuse meant
  to hurt a person, "kys", real-world threats, doxxing, sexual content involving
  minors, cold promotion, floods) is blocked, and `review` means "leave visible,
  ask staff". A message reaches the contextual decision only when a provider
  score reaches its own threshold (`CONTEXT_REVIEW_THRESHOLDS` in
  `src/moderation-policy.ts`), when it looks promotional, or when it is a ticket.
  Raw prompts are not logged.
- `POST /v1/triage` — `{ ticket, comments, reporterHistory, reporterBanned,
  reporterRecentChat }` → `{ priorityId, confidence, duplicates, evidence,
  draftReply, resolve, resolutionNote, model, costMicros }`. The triage prompt
  omits the reporter and claimer UUIDs and describes whether staff claimed the
  ticket.
- `POST /v1/welcome` — `{ player, onlinePlayers, isRejoin, recentWelcomes }` →
  `{ message, model, costMicros }` (casual Global welcome for new players during
  waking-hours host presence)

Errors are plain-text bodies with bounded outcomes:

| Status | Meaning                                   |
| ------ | ----------------------------------------- |
| 401    | auth header missing or wrong              |
| 415    | `application/json` required               |
| 413    | Payload over `STORM_BRAIN_MAX_BODY_BYTES` |
| 400    | Malformed JSON or schema violation        |
| 502    | Upstream LLM call failed (may still bill) |
| 500    | Unexpected failure                        |

Content admission treats unavailable screening as unpublished content without a
misconduct strike. Billed usage is metered even on 502s.

## Operations

- 1Password item `storm-brain` (Homelab vault) holds the service auth value
  and the dedicated OpenAI project key. The `openai` OpenTofu stack provisions
  the project and service account, restricts the model, and enforces a monthly
  spend limit. After a reviewed apply, hand the generated key to this item's
  `OPENAI_API_KEY` field and refresh the vault snapshot before deploying.
- Homelab chart `storm-brain` (namespace `storm-brain`): Deployment,
  Service, ServiceMonitor, NetworkPolicy. Game traffic comes only from the
  `minecraft-tsmc` namespace.
- Image `docker.io/shepherdjerred/storm-brain`, versioned through the
  version catalog.
- Flags deployment `storm/prod` supplies the model-selection flags.

## Configuration

| Variable                      | Required | Default       | Notes                                                                 |
| ----------------------------- | -------- | ------------- | --------------------------------------------------------------------- |
| `STORM_BRAIN_BEARER_TOKEN`    | yes      | —             | ≥32 chars, shared secret with the game                                |
| `LLM_GATEWAY_URL`             | yes\*    | —             | LLM gateway base URL; every model and moderation call goes through it |
| `LLM_GATEWAY_API_KEY`         | yes\*    | —             | Gateway virtual key for `storm-brain`                                 |
| `LLM_GATEWAY_CALLER`          | no       | —             | Caller tag sent as `X-LLM-Caller`                                     |
| `OPENAI_API_KEY`              | yes\*    | —             | Direct-OpenAI fallback, used only without the gateway                 |
| `STORM_BRAIN_MAX_BODY_BYTES`  | no       | 262144        | Per-request cap                                                       |
| `STORM_BRAIN_LLM_TIMEOUT_MS`  | no       | 60000         | Per-call LLM timeout                                                  |
| `PORT` / `METRICS_PORT`       | no       | 3000 / 9090   | Must differ                                                           |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no       | —             | OTLP HTTP collector (`alloy-gateway:4318` in prod)                    |
| `OTEL_SERVICE_NAME`           | no       | `storm-brain` | OpenTelemetry service name                                            |
| `ERRORS_DSN`                  | no       | —             | First-party Errors ingest DSN                                         |

\* Boot requires the gateway pair or `OPENAI_API_KEY`. When both are present the
gateway wins for classification, triage, and moderation alike.

`POST /v1/classify` and `/v1/triage` always answer an authenticated, valid
request. See
[`managed-flag-inventory.json`](../feature-flags/src/managed-flag-inventory.json)
for the remaining flags. The `storm-brain-decisions-model` variant selects the
OpenAI Decisions API model used by `/v1/moderate` contextual checks and
`/v1/classify` at service startup (default `gpt-6-luna`; must exist in
`@shepherdjerred/llm-models` with a native `decisions` route). The
`storm-brain-model` variant selects the generative model used by `/v1/triage`
at service startup (default `gpt-6-luna`; must exist in
`@shepherdjerred/llm-models` with a native route). Changing model flags takes
effect after the service restarts.

## Observability

- `GET /livez`, `GET /readyz` on the app port;
  `GET /metrics` plus `GET /livez` on the metrics port.
- `storm_brain_requests_total{flow,outcome}` — every request, bounded labels.
- `storm_brain_request_duration_seconds{flow}` — end-to-end latency.
- `storm_brain_cost_micros_total{flow}` — billed spend, failures included.
- `storm_brain_tokens_total{flow,kind}` — token mix (`input`, `output`,
  `cached`, `reasoning`, `cache_write`).
- JSON request logs. Prompt bodies and credentials never appear; validation
  failures log issue codes and paths only.
- OpenTelemetry trace export via `@shepherdjerred/bugsink-config/otel` when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and error reporting to first-party
  Errors when `ERRORS_DSN` is set.

## Development

```bash
bun --filter @shepherdjerred/storm-brain test
PORT=3000 METRICS_PORT=9090 STORM_BRAIN_BEARER_TOKEN=... OPENAI_API_KEY=... bun src/index.ts
```

To exercise the live brain against OpenAI, run with static overrides:

```bash
FEATURE_FLAGS_MODE=static \
  bun src/index.ts
```

Never attach production Flags from a workstation. In the cluster the chart
sets `FEATURE_FLAGS_MODE=flags` with `FLAGS_DEPLOYMENT=storm/prod` and
`FLAGS_TRANSPORT=trpc`.
