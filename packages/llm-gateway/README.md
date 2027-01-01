# `@shepherdjerred/llm-gateway`

Rust LLM reverse proxy (`:7480`) and TLS-terminating CONNECT forward proxy (`:8080`) with model catalog validation, policy enforcement, OTLP telemetry, Prometheus metrics, and S3/SeaweedFS body archival.

## Endpoints & Ports

- **`:7480` (HTTP API / Reverse Proxy)**: Provider reverse proxy (`reverse_proxy`), admin API (`admin`), public CA certificate (`GET /ca.pem`), and Prometheus metrics (`metrics`).
- **`:8080` (CONNECT Forward Proxy)**: TLS-terminating HTTP CONNECT proxy (`connect`) using gateway CA certificates (`tls`) for client-side tool traffic.

### Realtime WebSocket

`GET /openai/v1/realtime?model=<id>` (WebSocket upgrade) bridges to OpenAI
Realtime. `?model=` is required; a session without it is rejected with
`400`. The gateway records one spend event for each `response.done`, with its usage —
including
`input_token_details.audio_tokens`, `input_token_details.cached_tokens_details.audio_tokens`
and `output_token_details.audio_tokens` — priced with the model's
`audioInput` / `cachedAudioInput` / `audioOutput` catalog rates. Audio tokens
are a subset of the input/output totals, so the text rates apply to the
remainder. Image input tokens are priced at the text input rate. A model alias
in `?model=` is resolved before the upstream session opens; an alias to another
provider is rejected with `400`.

All events of a session share its trace. A response that is cut off is recorded with
basis `unknown`, and a session without any response with `not_applicable`.

### Subscription CONNECT proxy

The proxy decrypts connections to the hosts in `INTERCEPTED_HOSTS` (`src/tls.rs`)
and tunnels every other host unread. Two things also leave a listed host
unread. Each such connection is logged and counted in
`gateway_connect_unrecorded_total{host, reason}`:

- `passthrough`: an operator listed the host. Use this when a CLI update breaks
  under interception. `PUT /admin/v1/connect-passthrough` with
  `{"host": "api2.cursor.sh", "reason": "..."}` applies to the next connection
  and needs no deploy. While PostgreSQL is unreachable, each replica keeps the
  last list it read. The first read is at startup, before the proxy port opens,
  and the gateway exits if it fails. A migration lists `api2.cursor.sh`, so a
  new CA that permits it does not start interception. Remove the entry with
  `DELETE /admin/v1/connect-passthrough/api2.cursor.sh` once every workstation
  has run `toolkit llm proxy sync-ca` and restarted its coding CLIs.
- `ca_not_permitted`: the CA's name constraints leave the host out, so clients
  would refuse its certificates.

The proxy keeps the first 8 MiB of a decoded body. From the rest it keeps only
the fields that accounting needs, such as usage and model, marked
`"truncated": true`. It reads plain and gzip bodies.

Memory for recording is bounded for the whole process, whatever clients send:

- One of these fields is dropped if it is over 8 KiB, or if parsing it would
  take over 64 KiB.
- All captured bodies share 64 MiB. A body that finds no room is cut short, as
  if it were over 8 MiB.
- Turns are parsed one at a time, after the client has its answer.
- Parsed JSON can take 70 times the memory of its text. A body whose JSON would
  need over 32 MiB besides its strings is archived as
  `{"unparsed": true, "bytes": ..., "text": ...}`. Its usage and model are still
  recorded. A coding session of 8 MiB needs about 8 MiB.
- Bodies waiting for the archive share 64 MiB. A turn that finds no room within
  two seconds is recorded with its usage and without its bodies.
  Subscription turns are charged first, and only one of them waits. Those after
  it are archived with their bodies only if there is room at once.

`gateway_archive_body_cuts_total{reason}` counts every body that the archive has
less than the whole of: `too_long`, `capture_full`, `unparsed` or
`archive_full`. All but `too_long`, which is normal for a long session, raise
the `LlmGatewayArchiveBodiesCut` warning.

Grok Build's calls to `api2.cursor.sh` are Protocol Buffers without a published
schema. Each streaming call (Connect streaming, or gRPC) is recorded as one xAI
turn of model `unknown`, with no usage, price or body. Unary Connect calls are
not recorded.

### Multipart requests

Audio and image uploads name their model inside a `multipart/form-data` body.
The gateway reads that field so ACLs, aliases and kill switches apply, and
forwards every other byte unchanged. A form with two `model` fields is rejected
with `400`.

A key limited to certain models is refused with `403` when a request that would
run a model has no readable `model`: a missing field, a body the gateway cannot
parse, a Responses call that names only a stored `prompt`, or an OpenAI batch,
whose models are inside a file. An endpoint the gateway does not know is treated
as running a model. Listing, retrieving, cancelling, file uploads and token
counting stay available.

Parsed requests share 64 MiB besides their strings, and those that need at most
64 KiB share another 32 MiB, so that large ones cannot hold them up. A request
whose body is over 32 MiB, or whose JSON would need more than that, is refused
with `413` in the error format of the caller's API. One that finds no room within
ten seconds gets a `429`. Neither is sent to a provider or a fallback. A `413` is
counted in `gateway_budget_rejected_total` as `request_too_large`, and the log has
its caller and what was too large.

### What is recorded from a response

Usage, model and service tier are read from the whole response as it streams,
with fixed memory per connection. Archiving is separate and keeps the first
2 MiB. A Codex WebSocket turn is recorded from its request and final event,
however many frames are in between.

Time to first token runs from the request to the first event that carries
output, on both the reverse proxy and intercepted subscription traffic. A
response sent whole has none, and neither has a Realtime turn or a response in a
format the gateway cannot read, such as Grok Build's protobuf or a compression
other than gzip.

Only a request that runs a model creates spend. Retrieving or cancelling a
stored response returns the usage its creation was charged for, so those are
recorded with no usage and basis `not_applicable`. This leaves a gap for OpenAI
background responses (`background: true`) and OpenAI batches: the creating
request returns no usage and is `unknown`, and the later retrieval is not
charged. Nothing in this repository uses either through the gateway.

### When the caller leaves

A provider charges for what it was asked, whether or not the caller waited. So a
request goes on without its caller, for at most 5 minutes:

- **An answer that is not a stream** is read to its end, charged at its real usage and
  recorded with the provider's status. If the caller leaves while the finished answer is
  on its way to them, the rest is not read and the turn can have basis `unknown`.
- **A stream** is closed, which stops the provider. If the caller left before it
  started, it is recorded with basis `unknown`.
- **A request with no answer** by then is recorded with status `499` and basis
  `unknown`. A connection lost after sending is recorded the same way, with `502`.
- **Fallbacks** are not asked any more.

Abandoned requests of one replica share 32 MiB, which counts their text and its
parsed form. That is half of the memory for parsed requests, so the other half stays
free for requests whose caller waits. One that finds no room ends at once and is
recorded as `unknown`.

### Whole answers from Claude

A chat completion that is not a stream is held in memory to be translated, whether or not
its caller still waits. It can have 4 MiB. A longer one is charged, and its caller gets a
`502` that says so and tells clients not to repeat the request. Answers up to 64 KiB share
8 MiB and longer ones another 16 MiB, so 64 short and two long ones can arrive at the same
time. The others wait while their requests stay open, but none is refused. Only the answers
are limited, not how many requests Claude works on.

So that nobody waits for long, a caller has 60 seconds to read its answer, and Claude may
pause for 60 seconds once one has begun. After that the answer breaks off and its room is free. It
stays charged as far as its usage is known.

## Routing

### `/v1`: any provider

`POST /v1/chat/completions` and `POST /v1/responses` take OpenAI's format and
find the provider from `model`, which is an alias or a catalog model ID. An
unknown model gets `404`. A provider that cannot serve the endpoint gets `400`:

| Endpoint           | Providers                       |
| ------------------ | ------------------------------- |
| `chat/completions` | OpenAI, Groq, Google, Anthropic |
| `responses`        | OpenAI, Groq                    |

The same limits apply to an alias on a `/{provider}` route that targets another
provider. Those routes also carry embeddings (OpenAI, Google) and audio (OpenAI,
Groq) across.

### Chat completions with Claude

The gateway translates chat completions to Anthropic's Messages API and back,
including tools, images, structured outputs and streams. Anthropic's own
[compatible endpoint](https://platform.claude.com/docs/en/api/openai-sdk) cannot
cache prompts.

- **Unsupported parameters** get a `400` that names them, never silence. Examples
  are `seed`, `n` above 1, `logprobs`, non-zero penalties, `json_object`,
  `verbosity`, `prompt_cache_key`, custom tools and audio. A value that changes
  nothing, such as `n: 1`, is accepted. An alias with a fallback chain skips Claude
  for such a request, and returns the `400` only if no other target answers.
- **Rules that differ between Claude models** are left to Anthropic, whose `400`
  reaches the caller. For example, recent models refuse most `temperature` values,
  a forced `tool_choice` and a final assistant message.
- **Caching:** callers can put Anthropic's `cache_control` on the request, a
  content part or a tool. Without one, a request that already contains an
  assistant message is cached automatically. A first question is not, because
  writing a cache costs more than plain input.
- **Schema descriptions:** Claude has one place for the description of a
  `response_format`, inside the schema. The outer one is used only if the schema has
  none of its own.
- **Defaults:** `max_tokens` is 64,000 when the caller sets no limit, because
  Anthropic requires one.
- **System messages** before the conversation become the system prompt. Later ones
  keep their place. Only some models accept them, and only
  [straight after a user or tool message and before an assistant one](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages#limitations).
- **Empty messages** get a `400`, except two that are left out: an empty system
  message at the start, and an assistant message without text or tool calls. Claude
  sometimes answers with nothing, clients send that back, and Anthropic
  [joins the user messages](https://platform.claude.com/docs/en/api/messages/create)
  on either side. Text parts without text are left out of every message.
- **Thinking** is billed and counted in `reasoning_tokens`, but its text is not
  returned because the format has no field for it. Reasoning is therefore not kept
  between requests, including the steps of a tool loop: Claude sees its earlier tool
  calls but not why it made them. Use the `/anthropic` route where that matters.
- **Streams** end with `[DONE]` only if Claude finished. After a failure, an
  unreadable event or an early end the last chunk is an `error`.
- **Usage** counts cached tokens in `prompt_tokens`, as OpenAI does. Spend is
  recorded from Anthropic's own usage.

### Fallback chains

An alias can name targets to try, in order, when its first one fails:

```json
{
  "alias": "fast",
  "target_provider": "openai",
  "target_model": "gpt-6-luna",
  "fallback_chain": [{ "provider": "groq", "model": "openai/gpt-oss-120b" }],
  "retry_on_statuses": [429, 500, 502, 503, 529]
}
```

While `fallback_chain` is empty, `fallback_provider` with `fallback_model` acts as
a chain of one. An update that omits `fallback_chain` or `retry_on_statuses` keeps
the saved value.

- **When it moves on:** a connection that was never made, a status in
  `retry_on_statuses`, or a chat completion that
  [cannot be translated for Claude](#chat-completions-with-claude). It also skips a
  model that keeps failing, as described below. Once a fallback is being asked, any `4xx`
  except `408` moves on too: that provider cannot take the request. A timeout
  (`408`, `504`) or a connection lost after sending ends the request, because the
  provider may have run it.
- **When it does not:** if the first target has no API key, or lacks the endpoint.
  Every such request would fail, so the alias or the configuration is wrong, and a
  fallback would hide that and charge another provider.
- **What a key may reach:** a key may use an alias if it allows the alias name or
  its first target. A fallback is stricter: the key must allow the fallback model
  itself. Kill switches and budgets are checked again for each fallback.
- **What it skips:** a target that lacks the endpoint, and another provider when
  the request uses `previous_response_id`, `conversation` or a stored `prompt`.
- **What the caller sees:** the answer, with `X-LLM-Fallback: provider/model`. If no
  target answers, the caller gets the first failure. Only the answer is charged. An
  answer that has started and then breaks off is not asked for again.
- **What another provider receives:** the body, but none of the query parameters and
  no provider-specific headers.

Each replica stops sending such requests to a model after five consecutive failures,
and tries it again with one request every 30 seconds. Other models of the same
provider are not affected. A request with no usable fallback is always sent.

- **A failure** is a `5xx` answer, a lost connection, a caller that left after waiting at
  least 30 seconds without any part of an answer, or an abandoned request that
  ended without an answer after at least 30 seconds. One request counts as at most one failure.
- **Not a failure:** a caller that left sooner. What becomes of the request decides,
  because a sound answer can take longer than 30 seconds.
- **Any other answer** ends a row of failures, even if the caller is gone.
- **A `429`** neither counts as a failure nor ends a row of failures.

## Budgets and rate limits

Gateway replicas share every limit through PostgreSQL.

- **Key budgets** (`/admin/v1/budgets`) cap one virtual key per UTC day, week or
  month.
- **Shared budgets** (`/admin/v1/shared-budgets`) cap API spend by all keys, for
  one `provider` or, with `provider` omitted, for all providers. Subscription
  turns do not count because their cost is an estimate, not a charge. Unsettled
  Anthropic batch reservations do count.
- **Rate limits** (`rpm_limit`, `tpm_limit` on a key) apply to the last 60
  seconds. A request is admitted on an estimate of its tokens, then corrected to
  the usage the provider reported. The correction applies to the second in which
  the request was admitted, so it has no effect once a request has run for longer
  than the 60-second window: until then its estimate counts, and tokens beyond the
  estimate never do. A request that no provider received gives its estimate back.
  Realtime sessions count each response's tokens when it finishes. Clocks come from
  the database, and an old second counts until it is entirely outside the window,
  so a limit can be reached up to a second early.
- **Expiry** (`expires_at` on a key, RFC 3339) refuses the key from that time on.

A request over a hard limit gets `429`. A request over a soft limit proceeds, and
its response carries `X-LLM-Budget-Warning`, for example
`virtual_key:daily, global:monthly`. Budgets are checked before a request runs,
so requests already in flight can finish above the cap. An Anthropic batch instead
reserves its estimate before it is sent. Realtime responses carry no
warning header.

### Provider spend limits and billing cycles

The provider is the source of truth for routine spend enforcement. The preferred
gateway policy is a backup hard stop at roughly twice the expected API spend per
provider billing cycle. Daily and aggregate thresholds should alert if they would
otherwise block traffic sooner. Budget admission currently uses UTC calendar
months and gateway ledger costs, so its reset and total can differ from the
provider's. The finance plan's `billing_cycle_day` controls local credit grants
independently of budget admission.

Shared budget declarations can set `enforcement.warning_only` to keep a warning
threshold without denying requests. A provider's monthly backup budget can set
`enforcement.billing_cycle_day` and `enforcement.billing_account_id` after the
provider spend window, billing account, and routed scope are verified. This
counts finalized provider charges, recorded provider-priced calls outside
finalized days, and open batch reservations. The catalog total can still raise
a warning. Apply these declarations after the gateway and its policy clients
support them. Restore legacy declarations before rolling back to older readers.

Provider billing notices establish these dates:

| Provider  | Day | What the notice establishes                                                    |
| --------- | --- | ------------------------------------------------------------------------------ |
| OpenAI    | 26  | The November 26 API credit grant notice lists December 26 as the next renewal. |
| Anthropic | 20  | The December Claude Ultra receipt covers December 20 through January 20.       |
| Google    | 15  | The November 15 Google AI Ultra receipt lists December 15 as the next renewal. |

These dates apply to the named subscription or credit grant. Verify the API
organization or project spend-limit window in the provider console before using
a renewal day for enforcement.

OpenAI's $200 monthly subscription API credit and its daily complimentary tokens
are separate benefits. The finance configuration records up to 1 million flagship
and 10 million mini-group tokens per day. The daily allowance applies to eligible
traffic shared with OpenAI by enrolled projects. Compare gateway spend with
provider-reported cost after complimentary usage, and track subscription credits
separately when calculating cash spend.
[OpenAI's complimentary token policy](https://help.openai.com/en/articles/10306912-sharing-feedback-evaluation-and-fine-tuning-data-and-api-inputs-and-outputs-with-openai#complimentary-tokens-on-prompts-and-completions-shared-with-openai)

### Turns whose cost is unknown

A turn with basis `unknown` can still have cost money: its caller left, its connection
broke, or its provider never said what it used. Budgets count an estimate for it, in
`estimated_cost_usd`. Spend never includes that estimate.

- **Input** is one token for every 4 bytes of the request's text. An image or a file
  counts as 1,600 tokens, however long its encoded text is. A model that writes text reads
  at most its context window. All input counts at the full price, since nobody said what
  came from a cache, so a long cached conversation can count many times its real cost.
- **Output** is what a stream had sent when it ended. If nothing arrived, it is the
  request's own output limit, up to 4,096 tokens. Hidden reasoning is not counted.
- **A Realtime response** counts like the one before it in the same session, or as 4,096
  output tokens if it is the first.
- **No estimate** exists for a model without a price, for images and audio, or for a
  subscription turn. Turns from before migration 23 have none either, so they count
  nothing, as before.

Soft and hard limits both read cost plus estimates; a soft limit only warns. `/budgets`
and `/shared-budgets` report the estimated part as `estimated_usd`, next to `spent_usd`.
An estimate counts until the budget's period ends or an operator clears it. The price
backfill cannot replace it, because it prices from stored usage and these turns have none.
The one exception is a model that the catalog later lists as free at the time of the turn:
the backfill then sets its cost to zero, and the estimate no longer counts.

If an estimate is far too high and holds up a key, find the turn through
`GET /sessions/{session_key}/turns` and clear it. The totals follow at once.

```sql
UPDATE spend_events SET estimated_cost_usd = NULL WHERE id = '<turn>';
```

### Daily totals

Budgets read `spend_daily_totals`, which holds one sum per UTC day, billing mode,
provider and key, instead of adding up every turn of the period. Triggers on
`spend_events` keep it, so it covers every writer: replicas on an older release, the
price backfill, and SQL by hand, including `DELETE` and `TRUNCATE`.

- The sums are decimal numbers, so a budget that is reached exactly is reached. The
  floating-point sum used before put ten turns of $0.10 just under $1 and let an
  eleventh through.
- The admin API keeps the row of a deleted key, so its totals stay as they are. If the
  row is deleted in SQL, its spend moves to the total without a key. It counts in shared
  budgets either way.
- Costs and estimates have a column each, and budgets read their sum.
- `GET /budgets/totals-check` compares both with the turns. It returns the number
  `checked`, the number `different` and up to 50 `examples`, and never changes a total.
  Temporal's `llm-budget-totals-check` Schedule asks daily through
  `POST /internal/v1/budgets/totals-check`, and `LlmGatewayBudgetTotalsWrong` alerts on
  any difference.

If totals are wrong, let budgets add up every turn again while you look for the cause.
Run this in the gateway's database. It applies to the next request on every replica and
is in the audit log. `'totals'` undoes it.

```sql
UPDATE budget_sums SET source = 'turns';
```

To count all turns again, run the following. Spend that is being recorded waits for it
and is not lost. With production's half CPU, 1.3 million turns took a second on an idle
database and under 4 seconds next to ten requests a second.

```sql
SELECT rebuild_spend_daily_totals();
```

## Admin API

All `/admin/v1/*` routes require `Authorization: Bearer $ADMIN_TOKEN`.

### Policy

| Route                                                                   | Purpose                                                              |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `GET`, `POST /keys`                                                     | List keys with spend and current rate, or create one                 |
| `PATCH /keys/{id}`                                                      | Change limits, allowed providers and models, or metadata             |
| `POST /keys/{id}/toggle`                                                | Enable or disable a key                                              |
| `POST /keys/{id}/rotate`                                                | Replace the secret; `{"grace_seconds": n}` keeps the old one         |
| `DELETE /keys/{id}`                                                     | Revoke a key for good                                                |
| `GET`, `PUT /budgets`, `DELETE /budgets/{id}`                           | Budgets of one key, with what is spent, estimated, reserved and left |
| `GET`, `PUT /shared-budgets`, `DELETE /shared-budgets/{id}`             | Budgets across keys, reported the same way                           |
| `GET /budgets/totals-check`                                             | Whether the totals that budgets read equal the turns                 |
| `GET`, `PUT /kill-switches`, `DELETE /kill-switches/{id}`               | Kill switches                                                        |
| `GET`, `PUT /connect-passthrough`, `DELETE /connect-passthrough/{host}` | Subscription hosts to tunnel without decrypting                      |
| `GET /audit-log`                                                        | Policy changes, newest first                                         |

- Kill switches, budgets and rate limits apply to API traffic only. No kill switch, not
  even the global one, stops subscription traffic through the CONNECT proxy.
- In a `PATCH`, an absent field stays as it is. `null` clears `rpm_limit`,
  `tpm_limit` or `expires_at`. An empty list of providers or models allows all.
- A secret is returned once, by create and rotate. No response contains a hash.
- Without `grace_seconds`, a rotation ends the old secret at once. The limit is
  seven days. Replicas on a release older than migration 11 refuse the old secret
  immediately.
- Only the latest old secret has a grace period. Rotating again while one runs
  ends the older secret at once, whatever time it had left. That is also how to end
  a grace period early: rotate with `grace_seconds` again, so that callers on the
  current secret keep working while they move to the new one.
- A deleted key keeps its row, so its spend and batches stay attributed. Its
  budgets go, and its name becomes free.
- `last_used_at` is exact to the minute.

Triggers write each change to a key, budget, alias, kill switch, provider
priority, plan, credit grant or passthrough host to `policy_audit_log`, in the same transaction. That
covers direct SQL too, whose actor is `unattributed`. All admin callers share one
token, so the actor is only what the `X-LLM-Admin-Actor` header claims, or
`admin` without it. `GET /audit-log` accepts `resource_type`, `resource_id`,
`limit` (100 by default, at most 1000) and `before`, the ID of the last entry on
the previous page. It needs PostgreSQL.

### Reports

`since` is inclusive and `until` is exclusive. The window is the last day unless
noted. Except for `/traces`, these routes need PostgreSQL.

| Route                               | Returns                                                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /traces`                       | Archived turns, newest first                                                                                           |
| `GET /traces/{trace_id}`            | The first 1,000 archived spans of one trace, or 404                                                                    |
| `GET /facets`                       | Counts per provider, host, billing mode, caller, model, status class and cost basis, for the same filters as `/traces` |
| `GET /sessions`                     | Sessions with turns in the window. Totals cover those turns only                                                       |
| `GET /sessions/{session_key}/turns` | A session's turns, oldest first, paged with `limit` and `offset`                                                       |
| `GET /spend?group_by=`              | Usage per `caller`, `model`, `provider`, `virtual_key`, `host` or `billing_mode`, or in one row with `total`           |
| `GET /spend/daily?group_by=`        | The same per UTC day, over 30 days by default                                                                          |
| `GET /catalog`                      | The loaded catalog, and what each model ID was used for in 30 days. `catalog_id` is `null` for an ID the catalog lacks |
| `GET /fleet/parity`                 | Each workstation's last heartbeat, and when each of its harnesses last used a subscription                             |

- Workstations report to `POST /internal/v1/fleet/heartbeat`, which accepts only
  `LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN`. That token opens no other route. All hosts
  share it, so a host could report under another host's name. Names and versions are
  1 to 200 bytes long, with at most 50 CLIs and 16 KiB per request.
- `/sessions/{session_key}/turns` names each turn's archive with `span_id` and
  `archive_key`. `archive_key` is `null` when the turn has no archive. Both are `null`
  for turns recorded before the ledger kept the span, even if they have an archive.
- Reports have one connection of their own per replica, so that they cannot hold up
  requests or the recording of spend. `/keys`, `/usage/sessions`, `/finance/summary`,
  `/finance/daily`, `/budgets/totals-check` and the search of the price backfill use them
  too.
  - A report that waits 15 seconds for others answers `503` with the code `busy` and
    `Retry-After: 5`.
  - A query is stopped after 30 seconds and answers `504` with the code `timed_out`.
    Ask for a shorter window or filter it; the same request would take as long again.
  - A query is also stopped, within a second, when its client leaves.
  - `/traces/{trace_id}` and `/sessions/{session_key}/turns` read a single trace or
    session through an index, so they use the connections of requests and do not wait for
    reports. One runs at a time per replica. A lookup that waits 5 seconds for others
    answers `503` like a report, and one that takes 2 seconds is stopped with `504`.
  - Two replicas, and twice that during a rollout, use at most 4 * (16 + 1) = 68 of
    PostgreSQL's 100 connections.
- `/traces`, `/facets`, `/sessions` and grouped spend share these filters:
  - `provider`, `billing_mode`, `host`, `caller`, `model`, `cost_basis` and
    `status_class` (such as `4xx`) take several values. Repeat the name, as in
    `host=a&host=b`; a comma is part of the value. Any of the values may match,
    and no value means no filter.
  - `status_min` and `status_max`, both inclusive.
  - `unpriced_only=true` keeps turns that used something but have no price.
- `/traces` and `/facets` also accept `session_id`, `launch_id`, `agent_key`,
  `since` and `until`. Each facet ignores its own filter, so that its other
  values stay selectable. `/traces` has no default window.
- A full page of `/traces` or `/sessions` has an `x-next-cursor` header. Send its
  value back as `cursor`, with the same filters, for the next page.
- `/traces/{trace_id}` has the header `x-truncated: true` when the trace has more than the
  1,000 spans it returns.
- A turn belongs to its session ID, else its launch ID, else its trace ID.
- On `/sessions` the filters select turns, not whole sessions. A session is listed
  when at least one of its turns matches, and its totals cover only the turns that
  do. `/sessions/{session_key}/turns` has all of them.
- The cursor of `/sessions` carries the window of the first page, so turns that
  arrive later cannot move a session between pages. The exception is a turn that is
  written late: one that ended inside the window but was stored after the first page
  was read, as batches and imports are. It can move its session past the reader.
- Grouped spend answers `400` rather than leave rows out of a report of more than 5000. Use a shorter window or a filter.
- `api_cost_usd` is money. `subscription_equivalent_usd` is only what the API
  would have charged for subscription traffic, so grouped spend never adds the
  two together.
- `group_by=total` computes percentiles from the turns, which percentiles of groups
  cannot give. It covers both billing modes, so it reports `api_cache_savings_usd`
  and `subscription_cache_savings_usd` apart.
- Without `group_by`, `/spend` and `/spend/daily` ignore the filters.
- `cache_savings_usd` compares cache reads with plain input at the catalog's
  standard rates. It leaves out cache write fees and long-context surcharges.

### Finance

These routes need PostgreSQL.

Hub's Spend & Billing page shows configured API credits, estimated remaining
credits, and provider costs for the days the gateway has reconciled. Its OpenAI
complimentary token count comes from the billing worker's provider usage feed
for the gateway project for the current UTC day. The provider's billing console
remains the source for the actual credit balance.

For OpenAI and Anthropic, use the `organization` account in Spend & Credits
to record the console total, grant amount, included balance, exact expiry
when available, and purchased reserves. Record a new observation at renewal.
Keep the provider's displayed total even when rounding makes the components
differ by a cent. Updating the ledger never changes auto-reload or routing.

`GET /finance/runway` projects the last seven elapsed UTC days of provider costs
to the observed expiry, independent of the report range. It subtracts the
change in reported cost since a same-day observation. For historical entries
without an intraday baseline it starts with the next UTC day. Partial-day
provider delays can affect these estimates. Gaps and stale reports need review.
A difference exceeding 5% of the grant between successive comparable checks
prompts another observation. Purchased usage is an estimate of reserve draw,
never proof that the provider charged a card.

Operators can record an observed account balance from a provider export or
console in Hub. A balance snapshot records its source, observation time, last
fully covered UTC date where available, and optional expiry. The ledger shows a
variance only when account scope, expiry, and finalized usage coverage agree.
The billing worker replays recent provider costs weekly to pick up corrections.
It keeps provisional reports visible without treating them as finalized days.

| Route                                                        | Purpose                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `GET /finance/summary?since=&until=`                         | Cash position per provider and in total, over whole UTC days (both included, month to date by default) |
| `GET /finance/daily?since=&until=`                           | API cost, bill, applied credit and cash per day and provider, over the same days                       |
| `GET /finance/plans`, `PATCH /finance/plans/{provider}`      | Subscription fee, included API credit, cycle day and free daily tokens                                 |
| `GET`, `POST /finance/grants`, `DELETE /finance/grants/{id}` | Credit grants                                                                                          |
| `POST /finance/backfill`                                     | Prices turns recorded without a price                                                                  |
| `POST /internal/v1/billing/reconcile`                        | Stores provider bills. Accepts only `LLM_GATEWAY_BILLING_INGEST_TOKEN`                                 |

- A day's API cost is what the provider billed once the bill for that day is
  complete, and what the gateway recorded until then. `reconciliation_delta_usd`
  is billed minus recorded over days with a complete bill, so a positive value is
  use that bypassed the gateway.
- `/finance/daily` adds up to `/finance/summary` for the same days.
  `provider_billed_usd` is `null` until `is_complete`. A provider has no row for a
  day without turns or a bill.
- Range estimates use provisional OpenAI and Anthropic costs for elapsed days
  when available. Included and promotional grants precede purchased grants,
  earliest expiry first within each group. `net_cash_api_usd` is estimated
  uncovered usage. The current forecast uses console observations independently.
- The gateway creates a plan's monthly credit grant when it next reads a summary
  or receives a bill. Changing a plan leaves earlier grants alone.
- Migration 25 corrects day-one OpenAI and Anthropic plans and monthly grants
  to the renewal days above. Calendar spend caps are independent.

`POST /internal/v1/billing/reconcile` takes one row per account and UTC day, and
replaces the stored one:

- **`billed_usd`** is the cost of use after the provider's discounts and free daily
  tokens, and before any included or prepaid credit. The gateway applies the credit
  itself, so an amount net of credit would count it twice.
- **`is_complete`** says that the provider has counted the whole day. It is refused
  for a day that is not over in UTC. A day counts as billed only when all its rows
  are complete, so send every account, with a cost of zero if need be. Free tokens
  used today are shown from incomplete rows.

| Provider  | Source of `billed_usd`                                                                                                                             | Does it fit?                                                                                                                                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic | `cost.amount`, in cents, from [`GET /v1/organizations/analytics/cost`](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api) | Discounted cost before credits. Reports stay provisional because the refresh timestamp does not establish completeness.                                                                                                      |
| OpenAI    | `results[].amount.value` from `GET /v1/organization/costs`                                                                                         | In part: [free tokens do not appear as a cost](https://help.openai.com/en/articles/10306912). Whether credit is deducted, and when a day is complete, is not documented. Compare a day with the invoice before relying on it |

`POST /finance/backfill` prices each turn from its stored usage, at the catalog
price in force when it ran. It never changes a turn that has a price. The default
is a dry run, which reports rows and dollars per model and, for each budget, its
change in the current day, week and month, beyond the estimates that count
already. `newly_exceeded` marks a budget that would start refusing requests. A
dry run reads at most 500,000 turns. If `next` is not `null`, there are more,
and the report covers only those before it. `{"dry_run": false}` prices one page
of at most
1000 turns; send `next` back as `after` until it is `null`. Temporal's
`llm-price-backfill` Schedule does this daily through
`POST /internal/v1/spend/backfill`, which accepts
`LLM_GATEWAY_BATCH_RECONCILE_TOKEN`. Before the first run that applies prices, by
hand or by the Schedule, mark repeated turns as described below. Otherwise they get
a price as well.

A turn stays unpriced when the catalog does not list its model, or when the ledger
lacks what its price depends on. That is image counts, characters for speech models
priced by character, or any usage at all, as for the request that creates an OpenAI
batch. `models` in the report lists those turns by model, with the reason in
`outcome`.

Two kinds of turn can get a wrong price, so look for them in the dry run first. The
ledger does not record the endpoint, so an unpriced Decisions turn would be charged
for its output tokens. Turns from before migration 6 have no service tier, so flex or
priority use from then is priced at the standard rate.

### `GET /admin/v1/spend/daily?since=&until=`

Rolls `spend_events` up by UTC day, provider and billing mode over
`[since, until)` (RFC 3339; defaults to the 30 days before now). Hub's
`/llm/spend` chart reads it through `/api/llm/spend/daily`.

```json
[
  {
    "day": "2026-12-17",
    "provider": "openai",
    "billing_mode": "api",
    "cost_usd": 0.0124,
    "input_tokens": 125000,
    "output_tokens": 8300,
    "request_count": 2,
    "unpriced_request_count": 0
  }
]
```

### `POST /admin/v1/finance/duplicates`

An importer that is gone now recorded some calls from before 23 December 2026 more
than once: from the client's own trace, and again from the gateway or from a parent
span. Such a turn names the turn that stays counted in `spend_events.duplicate_of`.
Reports, budget totals and the price backfill read the view `counted_spend`, which
leaves these turns out. Nothing else about them changes, so clearing the column
restores every figure. A turn of a virtual key cannot be marked.

```json
{
  "action": "mark",
  "dry_run": true,
  "rows": [
    {
      "id": "7b0c1f0e-0000-4000-8000-000000000001",
      "duplicate_of": "7b0c1f0e-0000-4000-8000-000000000002",
      "input_tokens": 1000,
      "output_tokens": 50,
      "cost_usd": 0.0021
    }
  ]
}
```

- `action` is `mark` or `unmark`. `dry_run` is `true` unless set to `false`.
- One request takes at most 500 rows. The response has `changed`, `unchanged`,
  `changed_usd` and, for a dry run, `refused` with a reason per row.
- A live request with a row that no longer fits the ledger changes nothing. That is a
  turn with other tokens or cost than listed, another trace or provider than the turn to
  keep, or a cost that the turn to keep does not have.
- `packages/temporal/scripts/llm-ledger/correct-spend.ts` sends a list from a file in
  batches. The list describes real use, so never commit it.

Some use from before 23 December 2026 is in no row at all: the archives of a few Codex
runs were never imported.

Imported turns of AI SDK callers have no cached token counts. The client did not
archive them, so those turns are priced as if nothing was cached. This cannot be
repaired.

### `POST /admin/v1/finance/billing-mode`

The same importer recorded some subscription use of coding agents as `api`. This
corrects such turns to `subscription`, in the ledger and in the trace index. The turn
keeps what it said in `spend_events.recorded_billing_mode`. Its tokens, cost and cost
basis stay as they are, so the cost becomes a comparison and leaves API spend.

- `action` is `correct` or `undo`. `undo` restores the turn exactly.
- `rows` have `id`, `provider`, `input_tokens`, `output_tokens` and `cost_usd`.
- `dry_run`, the row limit and the response are as for duplicates, and the same script
  sends the list: `--kind billing-mode`.
- A live request changes nothing if any row has other values than listed, belongs to a
  virtual key, is a duplicate, or did not say `api` when it was recorded.

### Cost basis and spend coverage

Trace records expose `cost_basis` when the gateway knows how it obtained the
amount. `provider_reported` comes from the provider, `catalog` uses the rate
catalog, and `recorded` is a cost that an earlier import supplied.
`api_equivalent` is a comparison at a published standard API rate, and
`cost_basis_model` identifies the rate used. `unknown` means cost was
unavailable. Spend events also use `not_applicable` when no cost was expected:
the request failed without usage, or the endpoint does not run a model. The trace
index stores no basis for those. Older records can omit the basis. Both spend endpoints expose
`unpriced_request_count` so consumers can identify partial totals.

Catalog prices depend on the model's modality:

| Modality           | Priced by                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| `text`             | Tokens. Decisions pay for input only. OpenAI cache writes are part of input; Anthropic's are not |
| `image`            | Finished images in the response, plus input tokens                                               |
| `audio_duration`   | Seconds in the response, else measured from a WAV or MP3 upload                                  |
| `audio_generation` | Characters submitted, or tokens when the response reports them                                   |
| `free`             | $0 with basis `catalog`                                                                          |

A speech response sent as plain audio carries no token counts, so a model priced
by token is `unknown` unless the client streams events.

OpenAI gives eligible organizations free daily tokens on traffic they share with
it, and [those tokens do not appear as a cost](https://help.openai.com/en/articles/10306912-sharing-feedback-evaluation-and-fine-tuning-data-and-api-inputs-and-outputs-with-openai);
tool use is not included. A response whose service tier is `incentivized-tier`
(or `incentivized`) is recorded that way: `cost_usd` excludes its tokens,
`gross_catalog_cost_usd` keeps the catalog price, and
`complimentary_discount_usd` is the difference. That tier name comes from
OpenAI's Usage API. OpenAI does not document it as a value in responses, so free
traffic may arrive as `default` and be recorded at full price.

A service tier with no multiplier in the catalog is priced at the standard rate,
so it still counts against budgets. The gateway logs a warning and increments
`gateway_llm_tier_rate_missing_total`, and `service_tier` keeps the tier it saw.
Until the catalog has a multiplier for that model and tier, the fallback
understates a tier dearer than standard and overstates a cheaper one.

Muse Code's `muse-wonder-1.0-contributor` gets an API-equivalent estimate from
the Standard `muse-wonder-1.0` rates. Meta publishes $4 per million uncached
input tokens, $0.20 per million cached input tokens, and $20 per million output
tokens. These estimates stay in the subscription billing group. [Meta pricing](https://dev.meta.ai/docs/pricing-rate-limits)

## Anthropic Message Batches

The `/anthropic/v1/messages/batches` route requires PostgreSQL. It records the
submitting virtual key and uses that identity for status, results, cancellation
and deletion. The provider's workspace-wide list is unavailable with virtual
keys. Bring up the gateway's dedicated Anthropic workspace before enabling
Scout batch admission. An upstream key rotation can use the same workspace.
Before a workspace move, drain or explicitly reconcile all outstanding and
unresolved submissions while the earlier workspace remains accessible.

Batch creation checks each model against the key's policy and reserves estimated
charges in the ledger before sending the batch. The estimate uses the request
size, cache-write rates, requested output cap and capped web-search usage.
Budget admission includes unsettled item reservations. Actual provider usage
can differ from the estimate.

Results settle by batch and item ID. Successful items use the response model's
catalog batch-token rate and the standard web-search fee. A replay preserves
the original charge and attribution. The gateway releases the reserve for
unbilled items when their terminal results arrive. Batch metadata and accounting
are kept in PostgreSQL, while result bodies pass through as a stream.

The admin endpoint `POST /admin/v1/anthropic-batches/reconcile` dispatches
due batches, including those whose clients disconnected. A `202` acknowledges
newly started attempts and a `200` reports a pass with no new starts. The JSON
response counts attempts started by that request and includes a snapshot of
active leases, failed or expired attempts, and unresolved submissions. A
transfer that keeps making progress renews its PostgreSQL lease after the
HTTP response. Gateway replicas share two active reconciliation slots and the
next scheduled pass can recover a lease after a process restarts.
Temporal's `anthropic-batch-reconciliation` Schedule uses the dedicated bearer
token for `POST /internal/v1/anthropic-batches/reconcile`. Before deploying the
charts, create the Homelab vault item `llm-gateway-batch-reconciliation` with
field `LLM_GATEWAY_BATCH_RECONCILE_TOKEN` and refresh the vault snapshot. Trigger
the paused Schedule against a controlled batch and verify its settled spend in
the ledger before unpausing the Schedule and enabling Scout. The scheduled
endpoint reads accepted IDs from the ledger and fetches them through the
gateway's configured workspace. Monitor failed settlements and unresolved
submissions in its response. Anthropic keeps result downloads for 29 days after
creation. [Anthropic batch processing](https://platform.claude.com/docs/en/build-with-claude/batch-processing)

When acceptance is uncertain, the reservation stays open. Use the admin
endpoint `GET /admin/v1/anthropic-batches/unresolved` to identify the reservation
and confirm the upstream outcome in the original workspace. Submit the
`expected_virtual_key_id`, an `evidence` reference, and one of these actions to
`POST /admin/v1/anthropic-batches/unresolved/{id}/recover`.

- Use `attach` with the `provider_batch_id` when the batch exists. The gateway
  validates the provider creation window and the full set of result IDs before
  recording the attachment and queuing settlement.
- Use `release` when upstream evidence confirms the create did not take effect.

## Shutdown

On `SIGTERM` the gateway takes new connections for 5 more seconds, because Kubernetes
still sends some. Then it exits as soon as its work is on record. An idle gateway stops in
about 5 seconds.

- **Requests, abandoned ones too,** go on to their end.
- **Realtime and Codex WebSocket sessions** end after the response in progress. Idle
  ones are closed at once, and the client has to connect again.
- **After another 860 seconds** what is left is cut off and recorded with basis
  `unknown`. Intercepted subscription turns are not recorded.
- **The telemetry queue** is written out last.

The Pod gets 900 seconds for this, or about 20 seconds when its node shuts down.

## Configuration

Configured via environment variables (`src/config.rs`):

| Variable                            | Default                         | Purpose                                                   |
| ----------------------------------- | ------------------------------- | --------------------------------------------------------- |
| `HOST`                              | `0.0.0.0`                       | Reverse proxy / API bind address                          |
| `PORT`                              | `7480`                          | Reverse proxy / API listen port                           |
| `PROXY_HOST`                        | `0.0.0.0`                       | CONNECT proxy bind address                                |
| `PROXY_PORT`                        | `8080`                          | CONNECT proxy listen port                                 |
| `CATALOG_PATH`                      | `/etc/llm-gateway/catalog.json` | Path to `llm-models` catalog JSON                         |
| `DATABASE_URL`                      | —                               | PostgreSQL connection string for gateway persistence      |
| `ADMIN_TOKEN`                       | —                               | Bearer token for `/admin/v1/*`                            |
| `LLM_GATEWAY_BATCH_RECONCILE_TOKEN` | —                               | Bearer token for batch reconciliation and price backfill  |
| `LLM_GATEWAY_BILLING_INGEST_TOKEN`  | —                               | Bearer token for provider bills                           |
| `LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN` | —                               | Bearer token for workstation heartbeats; refused if unset |
| `OTEL_EXPORTER_OTLP_ENDPOINT`       | —                               | OTLP/HTTP collector endpoint (`alloy-gateway:4318`)       |
| `OTEL_SERVICE_NAME`                 | `llm-gateway`                   | OpenTelemetry service name                                |
| `SEAWEEDFS_ENDPOINT`                | —                               | SeaweedFS S3 endpoint (`seaweedfs-s3:8333`)               |
| `SEAWEEDFS_BUCKET`                  | `llm-archive`                   | Bucket name for archived request/response payloads        |

The gateway refuses to start if any two of the tokens are equal.

## Development

```bash
bun --cwd packages/llm-gateway run build
bun --cwd packages/llm-gateway run typecheck
bun --cwd packages/llm-gateway run lint
bun --cwd packages/llm-gateway run test
```

The extended tier uses the shared test harness to provision a disposable
loopback PostgreSQL database for batch ownership, reconciliation, concurrency
and replay tests.

```bash
bun --cwd packages/llm-gateway run test:extended
```
