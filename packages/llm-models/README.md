# @shepherdjerred/llm-models

Language-neutral catalog of the LLM models this repo uses or prices, with
pricing and capabilities. The source of truth is `src/catalog.json`, described
by [catalog.schema.json](catalog.schema.json) (JSON Schema 2020-12) and
validated at runtime by Zod in TypeScript and Pydantic in Python.

Units: text and image-input token prices are **USD per 1,000,000 tokens**;
image-output prices are **USD per image**; audio-duration prices are **USD per
hour of audio** (with optional minimum billable seconds); audio-generation
prices are **USD per 1,000,000 input characters and/or tokens**; `free`
endpoints price explicitly at **$0.00**. A text model that bills audio
separately (OpenAI Realtime, e.g. `gpt-realtime-2.1`) also carries
`audioInput`, `cachedAudioInput` and `audioOutput` per 1M audio tokens; audio
tokens are a subset of the turn's input/output totals and the text prices apply
to the remainder, and a turn reporting audio tokens against a model with no
audio price is not priced. Each entry carries provider
(`openai` | `anthropic` | `google` | `xai` | `meta` | `groq`),
display name, pricing (`text`, `image`, `audio_duration`, `audio_generation`, or
`free`, including cache pricing),
capabilities (temperature/top-p support, effort tiers, adaptive thinking),
context window, and status (`current` | `preview` | `deprecated`).

An entry's `provider` is who made and bills the model; its `routes.native`
provider is the transport `llm-runtime` calls, and only `openai`, `anthropic`,
and `google` are transports. A model the repo prices but never calls, such as
xAI's `grok-4.7` or Meta's `muse-wonder-1.0` whose usage local coding agents
log, or `gpt-realtime-2.1`, which streambot reaches over the Realtime
WebSocket rather than through `llm-runtime`, is marked `"pricingOnly": true`. It declares no routes (the schema rejects
one that does), `requireNativeRoute` refuses it with `PricingOnlyModelError`,
and route lookups never resolve to it, so the runtime cannot call it. Every
other `current` or `preview` entry must declare a native route.

## TypeScript consumption

The package entry is the built `dist/` output with the JSON alongside
(`bun run build` compiles TS and copies `catalog.json` into `dist/`), so it is
safe in both browser and node contexts — no `node:fs` read. Raw JSON is also
exported at `@shepherdjerred/llm-models/catalog.json`.

```ts
import {
  MODELS,
  getModel,
  getPricing,
  costForTextUsage,
  modelsByProvider,
  assertModelId,
} from "@shepherdjerred/llm-models";
```

`MODELS` is the Zod-parsed catalog; accessors include `isModelId` /
`assertModelId`, `getModel`, `getPricing`, `getPerTokenPricing`,
`costForTextUsage`, `allModelIds`, and `modelsByProvider`.

## Python consumption

`python/validate_catalog.py` is the Pydantic view of the same JSON and the
template for other Python consumers:

```bash
uv run packages/llm-models/python/validate_catalog.py
```

## Upstream cross-check

`scripts/sync-from-upstreams.ts` cross-checks every text model against two
public datasets — [models.dev](https://models.dev) and LiteLLM's
`model_prices_and_context_window.json` — for the unambiguous fields (input
price, output price, context window). It rewrites drifted values by default,
never adds or removes models, and deliberately skips cache prices and image
models (upstreams normalize those inconsistently); models absent from both
upstreams are reported as overlay-only and stay manually maintained.
Both upstream indexes are scoped to all six first-party text-model creators
(`openai`, `anthropic`, `google`, `xai`, `meta`, and `groq`), excluding regional
currency-converted mirrors, subscription-plan zero-cost rows, and third-party
gateways/resellers. `pricingOnly` text entries therefore get the
same two-source cross-check and upstream-coverage check as routable ones while
still skipping the native-route check.

An edit that fails a plausibility guard (see `priceDecision` /
`contextRejection`) is **withheld** rather than applied, and needs a human to
check the provider's own pricing page and decide — the catalog value is
sometimes the deliberate one. To keep the catalog's value, record the pair under
the entry's `acceptedUpstreamPricing` (`{ upstream, catalog }` per field) with a
`reason` and an `expiresAt`. The guard then stops reporting **that pair** until
that instant; the divergence is reported again if either half moves — a new
upstream price, or a later edit to the catalog value being protected — or once
the expiry passes. `expiresAt` is required on purpose: prices are time-bound, so
an acceptance that never lapses is the rot the field exists to prevent.
Historically `claude-sonnet-5` was the worked example — upstreams listed its
introductory rate, the catalog held the standard one, and the acceptance
expired when the promotion did. A run that withholds everything writes
no catalog diff, so both entry points give that outcome its own signal:
`--check` exits non-zero on withheld edits as well as on drift, and
`--report-json` writes the typed report for an unattended caller.

```bash
bun run sync                                     # apply drift, rewrite src/catalog.json
bun run scripts/sync-from-upstreams.ts --check   # report only, non-zero exit on drift or withheld edits
bun run scripts/sync-from-upstreams.ts --report-json /tmp/sync.json
```

The Temporal schedule `llm-catalog-refresh-weekly`
([packages/temporal](../temporal/)`/src/schedules/schedule-definitions.ts`)
runs this cross-check every Monday and opens a PR when pricing drifts. When
every edit is withheld there is nothing to PR, so the activity reads
`--report-json` and raises an `LlmCatalogDriftWithheld` Alertmanager
occurrence instead — one per **(model, field)**, the unit the cross-check
actually compares. Each measured field fires or resolves on its own evidence, so
a remediated finding closes on the next refresh. A field no upstream covers gets
no drift occurrence at all; `LlmCatalogEvidenceMissing` fires for it instead, so
the gap is stated rather than left as silence.

## Model version scanner

`scripts/model-version-scanner/cli.ts` audits `src/catalog.json` for newer
stable provider releases and scans tracked UTF-8 files across the repository
(excluding `sandbox/archive/`) for stale, deprecated, or uncataloged model IDs.
The weekly `llm-catalog-refresh-weekly` Temporal schedule runs it against a
clean checkout of `main` and opens a draft PR with verified edits and findings
needing review.

```bash
bun run scan -- --repo ../..
bun run scan -- --repo ../.. --format json
```

Use a tracked `.model-version-scanner.json` at the repository root for
intentional pins (`{ "pins": [{ "path", "id", "reason", "expiresAt" }] }`),
where `expiresAt` is the UTC `YYYY-MM-DD` date when the pin stops suppressing
review findings.

## Development

```bash
bun run build       # tsc + copy catalog.json into dist/
bun run test
bun run typecheck
bun run lint
```

Consumers include `packages/temporal` (bot-clone, data-dragon, budget
activities) and `packages/scout-for-lol` (Explore and report inference). Background
and history in Git.
