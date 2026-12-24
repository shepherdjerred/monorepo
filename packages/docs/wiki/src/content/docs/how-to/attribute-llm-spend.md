---
title: Attribute LLM spend
description: Configure virtual-key and X-LLM-Caller attribution, inspect API versus subscription spend and trajectories in Hub /llm, join Loki and Tempo for per-subject spend, and reconcile billed totals.
sidebar:
  order: 16
---

Attribute LLM traffic to a workload, billing mode, or individual subject across
`llm-gateway`, Hub `/llm`, Prometheus, Loki, and Tempo. For why these stores
carry different horizons and why subject IDs stay out of Prometheus, see
[LLM stack](/explanation/llm-stack/).

## 1. Configure workload and caller attribution

Give each workload its own `llm-gateway` virtual key so spend, budgets, and
traces resolve to a single caller automatically.

| Dimension            | Configured via                                                | Recorded in                                                  |
| -------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| Virtual key identity | `name`, `workload`, and `owner` on the virtual key            | `virtual_keys`, `spend_events`, `trace_archive_index`, OTLP  |
| Runtime caller tag   | `LLM_GATEWAY_CALLER` env var (`X-LLM-Caller` header)          | `@shepherdjerred/llm-runtime` gateway requests               |
| Fine-grained tags    | `x-llm-workload`, `x-llm-host`, `x-llm-session-id`            | Gateway OTLP spans (`llm.*`) and SeaweedFS archive envelopes |
| Subject identity     | Active OTel span or `x-llm-subject-kind` / `x-llm-subject-id` | Tempo spans (`llm.subject.*`) and `trace_archive_index`      |
| Billing mode         | Automatic: `:7480` -> `api`, `:8080` -> `subscription`        | `spend_events`, `trace_archive_index`, Prometheus metrics    |

1. Declare the workload's key in
   `packages/llm-policy/src/virtual-keys-desired-state.json`, with its limits and
   the 1Password item that receives the secret. Run `toolkit llm keys plan` to
   see the change, then `toolkit llm keys reconcile --only <name>` to create it.
2. In `@shepherdjerred/llm-runtime` workloads using gateway mode, set all three
   environment variables (`packages/llm-runtime/src/credentials.ts`,
   `packages/llm-runtime/src/gateway.ts`):

   ```bash
   LLM_GATEWAY_URL=http://llm-gateway.llm-gateway.svc.cluster.local:7480
   LLM_GATEWAY_API_KEY=<virtual-key>
   LLM_GATEWAY_CALLER=<service-or-worker-name>
   ```

   A process that runs several workloads reads one key for each instead; see
   "Giving a workload its key" in `packages/llm-policy/README.md`.

   Setting `LLM_GATEWAY_CALLER` attaches `X-LLM-Caller` to every gateway call
   including chat, embeddings, Decisions, audio transcriptions, moderations,
   and Anthropic batches.

3. For direct HTTP callers outside `llm-runtime`, pass W3C `traceparent` plus
   `x-llm-workload`, `x-llm-host`, `x-llm-session-id`, and
   `x-llm-subject-kind` / `x-llm-subject-id` when known
   (`packages/llm-gateway/src/auth.rs`).

## 2. Inspect spend by workload and billing mode in Hub `/llm/spend`

1. Open `https://hub.tailnet-1a49.ts.net/llm/spend`.
2. Read **API cash** and **Plan use at API prices** apart. API cash is what the
   API providers charge after free tokens and credits. Plan use is a catalog
   estimate for subscription turns captured over `:8080`, which nobody is billed
   for, so the console never adds the two.
   Pages open on the last 24 hours; choose a longer **Time range** for a trend.
3. The **Spend per day** charts plot the chosen range in whole UTC days from the
   gateway's daily rollup (`GET /admin/v1/spend/daily`), so they cover every
   recorded request rather than a sample of recent traces.
4. In **Spend by**, choose workload, key, model, provider, host or billing mode
   to break down requests, tokens, cost, errors and latency. Compare the result
   with the providers' bills in **Gateway against bills**.
   Open **Reported outside the gateway** at the end for provider usage, plan
   quotas and each tool's own figures.

   Hub runs one ledger report at a time, so over a long range the panels fill in
   one after another.

5. For scripted queries against the gateway or Prometheus:

   ```bash
   # Gateway 24h spend ledger (requires ADMIN_TOKEN via 1Password)
   scripts/onepassword/with-service-account.sh op run -- sh -c '
     curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" \
       "https://llm-gateway.tailnet-1a49.ts.net/admin/v1/spend"
   '

   # Gateway Prometheus series (bounded labels: provider, model, billing_mode, caller)
   toolkit prom query 'sum by (caller, provider, billing_mode) (increase(gateway_llm_cost_usd_total[24h]))'
   toolkit prom query 'sum by (caller, provider, billing_mode, token_type) (increase(gateway_llm_tokens_total[24h]))'

   # Direct llm-runtime catalog cost series
   toolkit prom query 'topk(10, sum by (service, workload) (increase(llm_cost_usd_total{type="catalog"}[24h])))'
   ```

Sum before anything else on Prometheus queries. Series carry `pod`, so a deploy
inside the window leaves two counter series per workload, and summing collapses
both lifetimes.

## 3. Inspect traces and payloads in Hub `/llm/traces`

1. Open `https://hub.tailnet-1a49.ts.net/llm/traces`.
2. Open **Filters** to narrow by billing mode, provider, host and more. Tick
   several values of one filter to see any of them; different filters must all
   match. Choose **Grouped sessions** or **Flat traces**. With a filter on, a
   session's totals cover only its matching turns.
3. Select a session or a request. The inspector shows the conversation, the cost
   receipt, the span waterfall, and the redacted payloads hydrated from Tempo
   and `s3://llm-archive`. Use **Open in Tempo** or **Archive JSON** for deep
   debugging.
4. For scripted lookups, query `GET /admin/v1/traces` with `limit`, `provider`,
   `billing_mode`, `caller`, or `session_id` parameters.

## 4. Attribute direct-runtime spend to a specific user (30-day window)

Because subject IDs are span attributes rather than metric labels, per-subject
dollar attribution for direct `@shepherdjerred/llm-runtime` callers joins Loki's
per-call cost logs to Tempo spans on `traceId` over Tempo's 30-day retention
window.

1. Pull the per-call cost records with their trace IDs from Loki:

   ```bash
   toolkit loki query '{namespace="scout-beta"} |= "llm.provider.response"' --since 24h --limit 200
   ```

   Namespaces are `scout-beta`, `scout-prod`, and `temporal`. A record whose
   `traceId` is null was made outside an active attribution span and cannot be
   attributed — that is a bug in the call site, not a gap in this procedure.

2. Resolve each trace to its subject in Tempo:

   ```bash
   toolkit tempo get <traceId> --jq '.trace.resourceSpans[].scopeSpans[].spans[]
     | {name, a: [.attributes[]? | select(.key|test("llm.subject")) | {(.key): (.value|to_entries[0].value)}]}
     | select(.a|length>0)'
   ```

   Sum the cost records sharing a trace ID to get that subject's total for the
   interaction. Filter on `gen_ai.operation.name` when you want one row per
   model call so the enclosing attribution span is not counted twice.

3. For recent activity without exact dollars (up to Tempo's three-hour metrics
   window), query Tempo directly:

   ```bash
   toolkit tempo metrics '{span.gen_ai.operation.name != "" && span.llm.subject.id != ""} | count_over_time() by (span.llm.subject.kind)' --since 3h
   ```

Workloads with no human requester declare `system` on purpose — scheduled
reports and match reviews are attributed to `system`, not unattributed. A span
with _no_ subject attributes at all indicates an unwrapped call site.

## Compare live and billed spend

The `llm-billed-cost-hourly` Temporal schedule reads OpenAI's organization
Costs and Usage APIs and Anthropic's Cost Report, per project and workspace:

```bash
toolkit prom query 'sum by (provider, account, window) (llm_billed_cost_usd)'
toolkit prom query 'sum by (account, model, service_tier, type) (llm_billed_tokens{provider="openai"})'
toolkit prom query 'time() - max by (provider) (llm_billed_reconciliation_last_success_timestamp_seconds)'
```

`window="today"` is the current UTC day; `window="7d"` is the seven UTC days
ending today. Compare the seven-day billed figure with live API spend
(`sum by (provider) (increase(gateway_llm_cost_usd_total{billing_mode="api"}[7d]))`
plus `sum by (provider) (increase(llm_cost_usd_total{type="catalog"}[7d]))`):

- **Billed below live** is expected for OpenAI projects with data sharing
  enabled. Complimentary tokens appear in `llm_billed_tokens` under a
  non-`default` service tier with no matching cost.
  `llm_billed_input_token_split` shows how many of those input tokens were
  cached or cache writes, by usage source. They are already in the input count,
  so do not add the two. An absent series means OpenAI did not report it.
- **Billed above live** means traffic not priced in the catalog — voice,
  transcription, or an unrouted key — or a catalog price that has drifted.
  Check which account moved before editing `@shepherdjerred/llm-models`.
- **Google** has no billed series. Its per-project spend is visible only in AI
  Studio and through Cloud Billing budget alerts.

The alerts divide by source: `LlmDailySpendHigh`/`Critical` fire on the live
series, `LlmBilledSpendHigh`/`Critical` on billed spend for the current UTC day,
and `LlmBilledReconciliationStale` when no reconciliation has succeeded for two
hours after the billing worker started.

To rotate the billing worker's admin keys, create a new OpenAI organization
admin key and Anthropic admin key, replace `OPENAI_ADMIN_KEY` and
`ANTHROPIC_ADMIN_API_KEY` in the dedicated `temporal-openai-usage-monitor`
1Password item, restart `temporal-billing-worker`, and trigger the schedule
once. Delete the prior keys only after
`llm_billed_reconciliation_last_success_timestamp_seconds` advances for both
providers. Never move these keys into the shared Temporal item: admin keys are
organization-wide credentials.

For the worker rollout procedure, use the
[Temporal worker deployment rollout guide](/how-to/roll-out-a-temporal-worker-deployment/).

## Credit balances are console-only

Hub **Ops → AI** shows provider usage, spend limits, and catalog estimates from
the provider APIs. It does not show remaining prepaid or promotional credit
balances: neither provider returns that balance to an API key (OpenAI's
`credit_grants` and Anthropic's `prepaid/credits` reads both require a browser
session), so no manual ledger is kept. Check the balance in the production
billing console when you need it, following the
[OpenAI billing guide](https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing)
and the
[Anthropic billing guide](https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage).
Exhaustion still surfaces on its own: the providers reject calls once credits
run out, and those failures are collected as quota and budget signals.

## Related

- [LLM stack](/explanation/llm-stack/) — gateway architecture, billing modes,
  store retentions, and why subject IDs stay out of Prometheus.
- [Rotate LLM provider credentials](/how-to/rotate-provider-credentials/) —
  virtual keys, gateway admin/upstream keys, workstation CA sync, and provider
  spend caps.
