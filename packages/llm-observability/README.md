# @shepherdjerred/llm-observability

OpenTelemetry tracing for LLM calls: thin wrappers that emit `gen_ai.*` spans
around provider and agent SDK calls, secret redaction helpers, and a read-only
S3 archive reader (`readArchiveObject`) used by Hub's `/llm` console to hydrate
gzipped payloads archived by [`packages/llm-gateway`](../llm-gateway/). Only
credentials are masked; prompts, responses, tool output, and Discord data are
never redacted. Consumers include [packages/temporal](../temporal/) and
[packages/pr-fleet-controller](../pr-fleet-controller/).

## Wrappers

Each wrapper takes the caller's own SDK invocation (the SDKs are optional peer
dependencies — nothing is bundled) and records one span following the OTel
GenAI semantic conventions: `gen_ai.system`, `gen_ai.operation.name`,
`gen_ai.request.model` / `max_tokens` / `temperature` / `top_p`,
`gen_ai.response.model` / `id` / `finish_reasons`, and
`gen_ai.usage.input_tokens` / `output_tokens` / cache read + creation tokens.
Message bodies go on `gen_ai.input.messages` / `gen_ai.output.messages`.

| Export                                                                         | Traces                                              |
| ------------------------------------------------------------------------------ | --------------------------------------------------- |
| `traceClaudeAgent` (`./wrappers/claude-agent`)                                 | A Claude Agent SDK message stream (async generator) |
| `attachCodexTrace` (`./wrappers/codex`)                                        | A Codex exec session, spans per turn/tool call      |
| `createCodexJsonlParser`, `pumpCodexStdout`, `addCodexUsage` (`./codex-jsonl`) | Codex JSONL event stream parsing                    |

All of these are re-exported from the package root; the per-wrapper subpaths
listed above exist so a consumer only type-checks against the peer SDKs it
actually uses.

Neither native SDK contributes to `llm_cost_usd_total`. Both bill against a
subscription rather than per call, so a cost figure from either would be an
API-equivalent price mixed into the same series as real per-token API charges.
They record tokens instead. `llm.cost_usd` remains on the Claude Agent span as a
provider-reported fact for reading a single trace.

Direct provider-SDK wrappers (Anthropic, OpenAI, Gemini, and the `claude` CLI)
are gone: every model call in the repository now goes through
`@shepherdjerred/llm-runtime`, which calls OpenAI, Anthropic, and Google
through `llm-gateway` (or directly in local development) via the AI SDK, so
those calls are instrumented by `RepositoryOpenTelemetry`
(`./ai-sdk-telemetry`) and the `withLlmSpan` / `setLlmResponseAttributes`
primitives in `./span-helpers` rather than by a per-provider wrapper.

## Subject attribution

`./subject` carries the vocabulary for _who_ a call was made on behalf of:
`LlmSubject` is a `{ kind, id }` pair over `discord_user`, `guild`,
`tracked_player`, and `system`. Not every workload has a requester — match
reports are generated for a tracked player and scheduled summaries can cover a
whole guild — so the kind travels with the id rather than every caller pretending to
have a user.

`withLlmSubjectSpan(name, subject, fn)` opens an **active** span carrying those
attributes. Activeness is the point, not a detail: `@shepherdjerred/llm-runtime`
reads `trace.getSpan(context.active())` when it stamps a call's trace id, so a
call made outside an active span reaches the provider with no trace id and its
cost log cannot be joined back to the span that names the subject.

The subject also travels through OpenTelemetry context, and `RepositoryOpenTelemetry`
stamps it onto every `gen_ai.*` span it opens. This is not a convenience: OTel
does not propagate attributes down a trace, and usage lands on the `gen_ai.*`
spans rather than on the attribution span above them. Without the context hop, a
query grouping by subject and summing tokens would be reading two different
spans and would return nothing. Calls made outside an attribution span carry no
subject attributes at all, so unattributed work stays visibly unattributed.

Subject ids are span attributes only. They must never become Prometheus labels —
the LLM metrics carry bounded service/workload/provider/model/outcome labels by
design, and Tempo is already the store for trace, session, and user ids.

## Archive reader and shared trace schemas

- `readArchiveObject` + `ArchiveConfig` (package root): SigV4-signed read-only
  SeaweedFS `GET` + gunzip helper used by Hub's `/llm` console to hydrate
  gateway-archived `.json.gz` payloads.
- `./llm-traces`: Zod-only trace and archive-ingest schemas retained for
  archive payload interoperability.

## Development

```bash
bun run test
bun run typecheck
bun run lint
```
