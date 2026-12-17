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

1. Issue a dedicated virtual key in `https://hub.tailnet-1a49.ts.net/llm/policies`
   with explicit `name`, `workload`, and `owner` fields (see
   [Rotate LLM provider credentials](/how-to/rotate-provider-credentials/)).
2. In `@shepherdjerred/llm-runtime` workloads using gateway mode, set all three
   environment variables (`packages/llm-runtime/src/credentials.ts`,
   `packages/llm-runtime/src/gateway.ts`):

   ```bash
   LLM_GATEWAY_URL=http://llm-gateway.llm-gateway.svc.cluster.local:7480
   LLM_GATEWAY_API_KEY=<virtual-key>
   LLM_GATEWAY_CALLER=<service-or-worker-name>
   ```

   Setting `LLM_GATEWAY_CALLER` attaches `X-LLM-Caller` to every gateway call
   including chat, embeddings, Decisions, audio transcriptions, moderations,
   and Anthropic batches.

3. For direct HTTP callers outside `llm-runtime`, pass W3C `traceparent` plus
   `x-llm-workload`, `x-llm-host`, `x-llm-session-id`, and
   `x-llm-subject-kind` / `x-llm-subject-id` when known
   (`packages/llm-gateway/src/auth.rs`).

## 2. Inspect spend by workload and billing mode in Hub `/llm/spend`

1. Open `https://hub.tailnet-1a49.ts.net/llm/spend`.
2. Review **Billing Totals** to separate **API Cash Total** (`billing_mode="api"`)
   from **Subscription Equiv Value** (`billing_mode="subscription"`).
   Subscription turns captured over `:8080` always display `$0.00` cash spend
   alongside an estimated catalog-equivalent value so subscription volume never
   inflates paid API totals.
3. Use the **Per-Workload & Billing Mode Reconciliation** table to break down
   requests, input/output tokens, and USD totals by caller, provider, and mode.
4. For scripted queries against the gateway or Prometheus:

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
2. Filter by billing mode (`all`, `api`, or `subscription`), provider, or search
   by caller, model, host, session ID, or trace ID.
3. Select a row to inspect its span latency waterfall, canonical `gen_ai.*`
   attributes, token counts, and redacted request/response payloads hydrated
   from Tempo and `s3://llm-archive`. Use **Open in Tempo** or **Download
   Archive JSON** for deep debugging.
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

## Reconcile the paid API budget

Use the paid API charges meter in Hub **Ops → AI** to check how much cash has
been spent this UTC month. Provider usage and credit balances are shown
alongside it.

1. In the production billing consoles, confirm automatic credit purchases are
   off. Verify each provider's free balance and any grant expiration or renewal
   date it shows. Follow the
   [OpenAI billing guide](https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing)
   and
   [Anthropic billing guide](https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage).
2. Read the current ledger with
   `toolkit flags get temporal/prod temporal-api-credit-ledger --json`. Compare
   its receipts against each active AI provider's billing history. Resolve any
   pending purchase before starting another top-up.
3. Check that the proposed top-up plus confirmed charges fits the combined
   budget in Hub. For each settled top-up or directly billed AI charge, record
   the provider, transaction identifier, UTC charge timestamp in `purchasedAt`,
   and amount in cents. When using `other` as the provider, prefix the
   transaction identifier with the provider name. Count prepaid usage when the
   credits were purchased.
4. Update the ledger in a
   [revision-checked Flags batch](/how-to/check-flag-inventory/). Set
   `receiptsReconciledAt` to the time you checked the providers' billing
   histories. For each provider's credit snapshot, set `balanceCents` and
   `verifiedAt`. Enter `expiresAt` and `renewsAt` when the provider confirms
   each date. Enter timestamps in UTC.
5. Read the flag back, then verify the next Hub snapshot reflects the new
   totals and timestamps. If Flags reports a revision conflict, reread the
   histories and incorporate newly recorded receipts before retrying.

Keep payment details and credentials out of the ledger. OpenAI API-key Codex
usage can draw on purchased credits. Check eligibility in the
[OpenAI API credit terms](https://developers.openai.com/api/docs/guides/chatgpt-api-credits).

## Related

- [LLM stack](/explanation/llm-stack/) — gateway architecture, billing modes,
  store retentions, and why subject IDs stay out of Prometheus.
- [Rotate LLM provider credentials](/how-to/rotate-provider-credentials/) —
  virtual keys, gateway admin/upstream keys, workstation CA sync, and provider
  spend caps.
