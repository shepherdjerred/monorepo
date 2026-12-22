---
name: feature-flags
description: Add or change typed configuration, environment variables, feature flags, targeting, defaults, or rollout behavior in this monorepo. Use whenever application behavior becomes configurable or gated.
---

# Feature flags and configuration

First-party applications use environment variables only for credentials and
bootstrap (`FEATURE_FLAGS_MODE=flags`, `FLAGS_URL`, and `FLAGS_DEPLOYMENT` as
`<catalog>/<stage>`). Other runtime behavior is a feature flag served by the
first-party `@shepherdjerred/flags` service and resolved by
`@shepherdjerred/config` and `@shepherdjerred/feature-flags`.

Resolution is `flag -> env -> file -> default`. Fall through only on absence:
`false`, `0`, and other resolved values stop the chain. A failing source is
observed and may fall through; a present invalid value throws. Empty environment
strings are absent.

Before adding a key:

1. Find the existing read site and determine whether it is per-call,
   session-scoped, or boot-wired.
2. Classify credentials/bootstrap versus behavior.
3. Define a Zod schema, safe production-compatible default, allowed sources,
   sensitivity, and targeting. A variant flag's value schema lives in the
   registry `packages/feature-flags/src/flag-value-schemas.ts` (encoding plus
   decoded Zod schema, no transforms), never only in the consumer: add the
   entry, run `bun run generate` in `packages/feature-flags`, and have the
   consumer use `schema: flagValueSchema(key)` with
   `kinds: { ...: flagValueKind(key) }`. The Flags server rejects writes that
   fail the registry.
4. New features default on in production and beta. Keep the code default,
   `packages/feature-flags/src/managed-flag-inventory.json` declarations, and
   active deployment projections (`packages/feature-flags/src/deployments.ts`)
   aligned, including environment overrides. Use flags to disable a feature
   when needed. Any non-global boolean requires an environment-scoped
   `defaultOffExceptions` entry with an explicit lifecycle `status` (see below).
   Missing declared keys are created in live Flags deployments automatically;
   existing targeting needs an explicit revision-checked rollout change via
   `toolkit flags` or `bun run check-flag-inventory`.
5. Test absence, explicit false/zero, invalid values, source failures, and
   provenance.

## Default-off exceptions and review handoff

Every entry in `defaultOffExceptions` (`packages/feature-flags/src/managed-flag-inventory.json`,
validated against `packages/feature-flags/src/exception-status.ts`) carries a
`status` from seven bounded values:

| Status                 | Overdue alert? | Required fields (`environment` + `reason` always) | Optional fields                                    | When to use                                                                          |
| ---------------------- | -------------- | ------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `implementing`         | Yes            | `issue`, `enableWhen`, `reviewBy`                 | `whereToTest`, `experimentId`                      | Active gated WIP before code and beta verification are complete.                     |
| `rollout_gated`        | Yes            | `issue`, `enableWhen`, `reviewBy`                 | `experimentId`, `whereToTest`                      | Held back by a staged rollout, external acceptance, or live Hub Experiment.          |
| `product_review`       | No             | `enableWhen`                                      | `whereToTest`, `issue`, `reviewBy`, `experimentId` | Implementation and beta verification are done; waiting on Jerred's product sign-off. |
| `beta_only`            | No             | `enableWhen`                                      | `issue`, `reviewBy`, `whereToTest`                 | Beta-stage targeting retained during a prod-only rollout or beta-only capability.    |
| `parked`               | No             | `enableWhen`                                      | `issue`, `reviewBy`                                | Intentionally paused pending an explicit future decision.                            |
| `entitlement`          | No             | _(none beyond `environment`, `reason`)_           | `issue`, `enableWhen` _(no `reviewBy`)_            | Permanent operator or user entitlement that should never default on globally.        |
| `no_deployed_consumer` | No             | `enableWhen`                                      | `issue` _(no `reviewBy`)_                          | Environment has no deployed workload reading this key yet.                           |

Agent handoff workflow:

1. Start gated work-in-progress with `status: "implementing"`, a tracked `AI`
   `issue`, concrete `enableWhen` criteria, and a realistic `reviewBy` date.
2. Once code and beta verification are complete and the feature is ready for
   Jerred's product sign-off, transition the exception to
   `status: "product_review"` and populate `whereToTest` with exact steps or
   URLs so it lands in the review queue without firing overdue alerts.
3. For flags gating a live Hub Experiment (`experiments` skill), use
   `status: "rollout_gated"` with `issue`, `reviewBy`, and `experimentId` (the
   experiment UUID), and link the flag (`--flag <deployment>:<key>`).
4. For permanent operator or user entitlements, use `status: "entitlement"`
   with no `reviewBy`.
5. Remove the `defaultOffExceptions` entry once the flag is enabled globally in
   that environment (schema validation rejects obsolete exceptions on always-on
   flags).

Inspect and triage exceptions via `toolkit flags` or the Flags UI:

- `toolkit flags exceptions [--status <status>] [--deployment <id>] [--overdue] [--json]`
  lists declared exceptions with live/beta state, issue, review date, and
  `whereToTest`/reason. `--overdue` matches only alerting statuses
  (`implementing`, `rollout_gated`) with `reviewBy < today` (UTC).
- `toolkit flags review` is a shorthand alias for `exceptions` that defaults to
  `--status product_review` when neither `--status` nor `--overdue` is passed.
- The Flags UI **Review** page (`https://flags.tailnet-1a49.ts.net/review`)
  shows the same queue for interactive review and direct links to each flag's
  editor.

Delivery includes verifying the feature is enabled in the intended live
deployment (`toolkit flags get <deployment> <flag>` or the Flags UI at
`https://flags.tailnet-1a49.ts.net`) and exercising its user-visible behavior.
A merge behind a disabled flag is incomplete unless the default-off exception
is recorded. When a flag gates an uncertain trial rather than a straightforward
feature rollout, pair it with a Hub Experiment (`experiments` skill), link the
flag (`--flag <deployment>:<key>`), set `status: "rollout_gated"` with
`experimentId`, and attach the observed flag-change receipt as evidence.

Do not make `@shepherdjerred/config` depend on the Flags provider;
`@shepherdjerred/feature-flags` injects the source. Never label metrics by
unbounded targeting keys or log sensitive values. A flag evaluation of `false`
is an answer, not an outage.

Flags evaluation (port `7361` in-cluster: `/v1/deployments/:catalog/:stage/snapshot`,
`/v1/evaluate`, and their tRPC procedures at `/trpc`, read through
`FLAGS_TRANSPORT`) and management (port `7360`) use separate listeners and
NetworkPolicy ports. Evaluation is credentialless and rejects `Authorization`
headers. Management writes require verified Tailscale operator identity or the
brokered `FLAGS_MACHINE_TOKEN` (`flags-auth` in 1Password, resolved via
`toolkit flags --machine` or `toolkit run --env FLAGS_MACHINE_TOKEN`); follow
the [flag inventory operator how-to](../../packages/docs/wiki/src/content/docs/how-to/check-flag-inventory.md)
and never put management credentials in consumer configuration.
