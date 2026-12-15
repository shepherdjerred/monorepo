---
name: experiments
description: Plan, run, measure, and decide an experiment in Hub through toolkit experiments. Use proactively whenever proposing, implementing, or deploying a change to improve an uncertain live metric or behavior — such as CI workloads/speed, SSD writes, memory/CPU/storage tuning, caching, reliability heuristics, or product/UX/SEO tweaks — as well as when reviewing due experiments.
---

# Experiments

Use **Hub → Experiments** (`toolkit experiments`) whenever you are changing a
live system to improve something without being confident in the outcome — not
only when an operator explicitly asks for an experiment.

- **Use an experiment** for empirical or uncertain improvements: CI speed and
  workloads, SSD write/IO reduction, cache tuning, memory/CPU/storage limits,
  cost reductions, heuristic/threshold tweaks, or product/UX/SEO/analytics
  changes where live observation determines whether the change actually helped
  without regressing guardrails.
- **Skip an experiment** for deterministic bug fixes, mechanical refactors,
  type/lint/test chores, dependency hygiene, or features whose acceptance is a
  binary pass/fail check.

Read the [Toolkit Experiments reference](../../../packages/toolkit/README.md#experiments)
for command flags and JSON payload shapes. Before any edit to an existing
record, read its latest revision with `toolkit experiments show <id> --json`
and pass `--expected-revision`. If a write loses its response, retry with the
same `--request-id`, revision, and payload before issuing a new write.

## End-to-end lifecycle

1. **Baseline & plan.** Capture the pre-change quantitative baseline _before_
   deploying using the owning measurement tool (`toolkit ci timings`/`analyze`,
   `toolkit prom`, `toolkit loki`, `toolkit analytics`, `toolkit perf`,
   `toolkit ops summary`, or Hub views). Define:
   - `change`, `hypothesis`, `scope`, `successCriteria`, `measurementMethod`,
     `baseline`, and `guardrails`;
   - `reviewDate` (Pacific `YYYY-MM-DD`): today's Pacific date for short-window
     trials (minutes to hours), or the target calendar date for multi-day
     trials.
2. **Create, start, and link.** Create and start the experiment once the plan
   is ready:
   - `toolkit experiments create --start --file plan.json --json` (`owner`
     defaults to the current session actor when omitted; pass `--owner` to
     override).
   - Link the implementing PR (`toolkit experiments link <id> --expected-revision <rev> --link-url <pr-url> --label "PR #<N>"`),
     any Tracker issue (`--tracker AI-123`), controlling feature flag
     (`--flag <deployment>:<key>`), and baseline dashboard or query URL.
   - Include the canonical Hub Experiment URL in the PR body (`## Why` or
     `## Demo`).
3. **Deploy & verify live.** Land the PR (when authorized) and confirm the
   change actually took effect on the target system (`toolkit ci wait --main`,
   `toolkit deploy wait <ID>`, `toolkit deployed <selector>`, Argo CD sync, or
   `toolkit flags get`). Apply any flag change through `toolkit flags` under
   its own authorization, and record a flag-change receipt in `evidence` only
   when the before/after values and revision were observed.
4. **Measure.**
   - **Short-window (minutes to hours — e.g. CI speed, SSD writes, memory,
     latency):** stay in the session through the measurement window using one
     blocking wait or scheduled wakeup (never sleep-poll loops). Collect
     post-deploy numbers matching the baseline method and record them with
     `toolkit experiments evidence <id> --expected-revision <rev> --note "..."`.
     Record protocol adjustments as `amend` with rationale.
   - **Multi-day (e.g. SEO, retention, conversion, weekly cost):** confirm the
     change is live, record the initial live verification as `evidence`, confirm
     `reviewDate` is set in Hub (so Ops Snapshot's `experiments:due-for-review`
     signal surfaces it when due), and report
     `Not done: experiment <id> running until <YYYY-MM-DD> (<hub-url>) (owner: me|Jerred)`.
5. **Decide & act.** Compare observed evidence against `successCriteria` and
   `guardrails` (short-window trials may be reviewed as soon as their window
   completes, without waiting for `reviewDate` to pass):
   - **Autonomous when clear:**
     - Criteria met and guardrails clean → `toolkit experiments review <id> --expected-revision <rev> --outcome keep --rationale "..."`.
     - Criteria missed or guardrails regressed (and reverting is safe) → record
       `--outcome revert` (or `--outcome inconclusive` if there is no signal and
       the cleanup direction is clear) and execute the safe revert (flip the
       flag back or land a revert PR under session authorization), verifying the
       revert is live.
     - Window genuinely under-sampled → `--outcome extend --review-date <later YYYY-MM-DD> --rationale "..."`
       (keeps status `Not done`).
   - **Ask Jerred** when the evidence shows an ambiguous tradeoff (e.g. primary
     metric improved slightly while a guardrail regressed) or when acting on the
     decision is risky or irreversible (data migrations, destructive storage
     changes, user-facing breaking changes).
6. **Close out.** Only report `Done — safe to close.` after the experiment is
   `decided` and any resulting revert or flag cleanup is verified live. Include
   the Hub Experiment URL, baseline vs. post-deploy numbers, and final outcome
   in the closing report.
