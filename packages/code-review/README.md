# @shepherdjerred/code-review

Provider-neutral library for reasoning about automated PR code review: which
bots post reviews (Codex, Greptile, Qodo, CodeRabbit, Cubic, CodeAnt AI), whether each has
finished reviewing the head commit, and whether their unresolved findings
should block. It is the single shared vocabulary behind Temporal's
weighted round-robin PR review workflow and the PR
fleet controller ([packages/pr-fleet-controller](../pr-fleet-controller/)).

## Model

A `ReviewProvider` (see `src/types.ts`) declares everything consumers need:

- **`authorLogins`** — the provider's exact GitHub logins.
  `isProviderAuthor` (`src/identity.ts`) strips the REST `[bot]` suffix and
  compares exactly (case-insensitive), never by substring, so a look-alike
  login cannot impersonate the provider and satisfy the gate.
- **`completion: CompletionStrategy`** — how "reviewed the head commit" is
  detected:
  - `check-run`: the provider posts a check-run matching `namePattern` per
    reviewed commit (Greptile).
  - `review-at-head`: the provider posts a PR review whose
    `commit_id === head`; because a clean PR leaves no review artifact,
    `cleanSignal` says how "reviewed, nothing to flag" is detected. Codex
    accepts either its receipt comment ("Didn't find any major issues", naming
    the reviewed commit by a 10-character abbreviation) or a head-bound 👍
    reaction; it often posts only one. `cleanSignal: "none"` declares the provider always posts a
    review object, so a missing review means "not reviewed yet". CodeRabbit
    also accepts its completed clean comment: trusted bot identity, a fresh
    timestamp, an explicit no-actionable-comments result, and final coverage
    metadata whose source and covered SHAs both equal the head are required.
    CodeRabbit can put that result in the original `recent_review` section
    or in a separate `recent_review_status` section. The latter must contain
    only the clean result and may precede a separate review information panel.
    Walkthrough text and rewritten commit links alone never count. Inline and
    review-body findings still pass through the existing severity gate.
  - `issue-comment`: the provider maintains findings in a persistent issue
    comment and posts a separate acknowledgement naming each reviewed head
    (Qodo). Consumers reuse that same comment snapshot when parsing findings.
- **`parseReviewBodyFindings`** — parses findings that live only in the
  provider's review bodies (CodeRabbit's "outside diff range" sections, which
  the platform would not let it post inline) into threads ahead of
  attribution, so they share their review's ordinal and merge with their
  thread copies via `findingKey`. Only badged findings may be emitted;
  severity-less sections (nitpicks) never block. `null` for providers whose
  every finding is an addressable thread.
- **`parseSeverity`** — parses a P0–P3 badge from a review comment body into a
  numeric priority (0 = most severe), or `null` when unbadged.
- **`detectSkip: SkipStrategy | null`** — how a deliberate skip ("no
  reviewable files", excluded author, …) is recognized on issue comments.
- **`detectBlocked: readonly BlockedSignalStrategy[] | null`** — how a provider-side
  block (Codex quota exhaustion: "reached your Codex usage limits", in
  either the full or the short notice wording) is recognized on issue
  comments. Unlike a skip this is a FAILING
  terminal state — no review happened — so the gate fails fast with the
  provider's remediation instead of polling to its deadline. Only a
  provider-authored match posted at/after the head push counts, so a stale
  notice cannot pin a newer head. The failed decision carries
  `blockedReason`. Quota exhaustion maps to `REVIEW_GATE_BLOCKED_EXIT_CODE`
  (42), the status the Woodpecker wrapper treats as advisory. A missing
  CodeRabbit bot seat and every other failure map to `REVIEW_GATE_FAILURE_EXIT_CODE`.
- **`requestReview: ReviewRequestStrategy | null`** — how to ask for a
  (re-)review of the head, with an idempotency marker so a consumer never
  posts a duplicate trigger comment; `null` for providers that review
  automatically. `requestReviewAtHead` takes two tokens: `token` reads the
  comments that hold earlier markers and `requestToken` posts the trigger,
  because a provider honors its command only from an account it serves
  (Codex ignores a GitHub App bot) while reads can use any identity.
- **`botAuthoredPullRequestPolicy`** — whether bot-authored PRs still require
  this provider's review (`review`) or are explicitly skipped (`skip`).
- **`botAuthorAllowlist`** — with policy `review`, the exact GitHub App logins
  whose PRs the provider is known to review; every other `Bot` author is
  skipped (`reviewGateSkipReasonForAuthor` → `bot-author`). Codex lists
  `long-summer-intern[bot]` (the ci-base/ci-playwright image pin promotions,
  `ci/scripts/images/update-ci-image-pin-github.ts`). Promotion PRs arm
  `gh pr merge --auto`, and the gate only passes with a review in hand: a
  skipped Codex beside CodeRabbit's missing seat is a hard fail, which is why
  #4312 waited 21 h for a human merge. Codex reviews App-authored PRs when
  asked (#3588).

### Gate semantics

`evaluateGate` (`src/gate.ts`) is pure and fixture-tested. Given the head SHA,
the resolved `ReviewState` (`reviewing` | `reviewed` | `errored`), and the PR's
review threads, it returns `waiting`, `passed`, or `failed`. A thread blocks
iff it is authored by the active provider, unresolved, not outdated, and
carries a severity at or above the threshold (`priority <=
maxBlockingPriority`; the CI gate reads `REVIEW_MAX_BLOCKING_PRIORITY`;
`STRICT_P0_P1_POLICY` blocks unconditionally on P0/P1 while keeping P2/P3
advisory). Threads without a severity badge never block. `errored` review jobs
fail the gate rather than being trusted; when the error carries a recognised
block reason (e.g. `usage-limited`), the failure names the operator's
remediation instead of asking for a re-trigger.

`evaluateMultiGate` combines one pass across providers: any `passed` provider
passes the gate unless an unresolved, current, provider-authored P0 stands
anywhere — a P0 vetoes the whole gate and fails fast, even while other
providers are still reviewing. Otherwise any `waiting` provider keeps the gate
waiting. When every provider failed, unanimous quota blocks stay on
the advisory path (`usage-limited` → exit 42); a missing seat or findings failure
among them fails hard (exit 1) with the blocked providers noted as ignored.
A block is never a pass: no review happened.

### Smooth weighted round-robin

`selectNextWeightedProvider` and `applyProviderCooldown`
(`src/weighted-round-robin.ts`) implement deterministic Nginx Smooth Weighted
Round-Robin across configured providers (`ProviderWeights`). Selection filters
out providers incompatible with the PR author (`reviewGateSkipReasonForAuthor`),
per-PR excluded providers, and providers with active cooldowns
(`cooldownUntilMs > nowMs`), while preserving `currentWeights` across temporary
exclusions so fairness recovers cleanly.

## Providers

Registered in `src/providers/registry.ts`: **`codex`** (the default,
`DEFAULT_PROVIDER_ID`), **`greptile`**, **`qodo`**, **`coderabbit`**,
**`cubic`**, and **`codeant`**.
`resolveProvider(id)` throws on an unknown id — a typo'd provider id fails
loudly instead of gating against the wrong bot. Every provider declares an
explicit manual review command (`requestReview`) so Temporal's weighted
round-robin controller can trigger only the assigned reviewer while repository
bot configs disable automatic push triggers.

## Entry points

| Import                                             | Contents                                                                                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@shepherdjerred/code-review`                      | Pure core: types, severity/identity parsing, `evaluateGate`, `STRICT_P0_P1_POLICY`, smooth weighted round-robin, providers, and `review-signal/v1` (`src/signal.ts`) |
| `@shepherdjerred/code-review/weighted-round-robin` | Pure Nginx Smooth Weighted Round-Robin selection (`selectNextWeightedProvider`, `applyProviderCooldown`)                                                             |
| `@shepherdjerred/code-review/github`               | GitHub I/O: fetch PR author, review threads, skip reasons, latest provider review/reaction, and `resolveReviewState`                                                 |
| `@shepherdjerred/code-review/head-pushed-at`       | Resolve when the head commit was pushed (review-latency measurement)                                                                                                 |

The split is deliberate: pure consumers don't pull in the GitHub layer.

## Usage

```ts
import { resolveProvider, evaluateGate } from "@shepherdjerred/code-review";
import {
  resolveReviewState,
  fetchReviewThreads,
} from "@shepherdjerred/code-review/github";
import { fetchHeadPushedAt } from "@shepherdjerred/code-review/head-pushed-at";

const provider = resolveProvider(Bun.env["REVIEW_PROVIDER"]);
const repo = "shepherdjerred/monorepo";
const number = 1234;
const head = "0123456789abcdef0123456789abcdef01234567";
const token = Bun.env["GH_TOKEN"] ?? "";

// `review-at-head` and `issue-comment` providers need the push time. It binds
// commit-less clean-review signals to this head.
const headPushedAt =
  provider.completion.kind !== "check-run"
    ? await fetchHeadPushedAt({ repo, sha: head, prNumber: number, token })
    : null;

// Resolve completion FIRST, then fetch threads — never concurrently, or the
// gate can pass on a thread snapshot older than the review it just observed.
const state = await resolveReviewState({
  provider,
  repo,
  head,
  prNumber: number,
  token,
  headPushedAt,
});
const { threads } = await fetchReviewThreads({
  repo,
  number,
  token,
  provider,
  issueComment: state.issueComment,
});

const decision = evaluateGate({
  head,
  provider,
  reviewState: state.state,
  threads,
  maxBlockingPriority: 1,
  skipReason: state.skipReason,
});
```

## Development

```bash
bun run test        # bun run test
bun run typecheck
bun run lint
```

Repository-wide automated review scope lives in the root
[AGENTS.md](../../AGENTS.md#git-and-pull-requests) (`Git and pull requests`
section), and directory-specific `Code Review Rules` for repository check data
live in [config/AGENTS.md](../../config/AGENTS.md#code-review-rules) (wired into
Greptile via [config/.greptile/files.json](../../config/.greptile/files.json)).
This package implements the mechanics, not the policy.
