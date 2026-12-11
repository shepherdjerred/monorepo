# Renovate Release-Notes Eval Suite

Repeatable deterministic and cross-model LLM evaluation harness for the Renovate release-notes enrichment pipeline (`packages/temporal/src/activities/ops/renovate-delta/`).

## Files

- `golden-corpus.json` — 25 representative packages across 4 cohorts (`official-blog`, `tag-prefix-monorepo`, `non-github-moved-registry`, `edge`).
- `grade-deterministic.ts` — 6 hard deterministic graders (`accounted`, `hasUsefulNotes`, `linksVerified`, `officialNotesPreferred`, `targetVersionGrounded`, `honestProvenance`) plus a cached SSRF-safe HTTP 200 checker.
- `grade-quality.ts` — Renders each entry into the exact text layout of `renovate-drawer.tsx` and scores 1–5 on `readability`, `usefulness`, `grounding`, and `linkQuality` using `gpt-5.6-sol` (cross-model judge distinct from the `gpt-6.1-sol` synthesizer).
- `run.ts` — CLI runner for `baseline-live`, `golden`, and `live` modes.
- `grade-deterministic.test.ts` — Offline unit tests for all deterministic checks, quality gates, and `golden-corpus.json` schema validation.

## Running Unit Tests

```bash
bun --cwd packages/temporal --no-install --bun vitest --config ../../vitest.config.ts run evals/renovate-delta/grade-deterministic.test.ts
```

## Running the Eval CLI

All commands run from `packages/temporal` (or via `bun --cwd packages/temporal run evals/renovate-delta/run.ts ...`).

### 1. Capture a Live Baseline (`baseline-live`)

Reads `renovate-deltas/v2/latest-index.json` from S3 (or a saved JSON snapshot via `--input`) and grades every unique cached item. Pass `--no-exit-fail` when capturing a baseline that is expected to fail acceptance gates.

```bash
bun --cwd packages/temporal run evals/renovate-delta/run.ts \
  --mode baseline-live \
  --no-exit-fail \
  --out /tmp/renovate-baseline.json \
  --md /tmp/renovate-baseline.md

# Or against a previously downloaded latest-index.json:
bun --cwd packages/temporal run evals/renovate-delta/run.ts \
  --mode baseline-live \
  --input /tmp/latest-index.json \
  --no-exit-fail \
  --out /tmp/renovate-baseline.json
```

### 2. Run Locally Against the Golden Corpus (`golden`)

Builds a synthetic `RenovateRankingSnapshot` from `golden-corpus.json` and executes `runRenovateDeltaEnrichmentPipeline` against an in-memory `RenovateDeltaStore` (production S3 is never mutated). Uses `GH_TOKEN` if present in the environment.

```bash
bun --cwd packages/temporal run evals/renovate-delta/run.ts \
  --mode golden \
  --judge \
  --out /tmp/renovate-golden.json \
  --md /tmp/renovate-golden.md
```

### 3. Verify Live Post-Deployment & Compare (`live`)

Grades the live S3 `latest-index.json` and prints a Before vs After delta table against a saved baseline report:

```bash
bun --cwd packages/temporal run evals/renovate-delta/run.ts \
  --mode live \
  --judge \
  --judge-limit 25 \
  --compare /tmp/renovate-baseline.json \
  --out /tmp/renovate-live.json \
  --md /tmp/renovate-live.md
```

## Flags

| Flag                        | Description                                                       |
| --------------------------- | ----------------------------------------------------------------- |
| `--mode <mode>`             | `baseline-live`, `golden`, or `live`                              |
| `--input <index.json>`      | Load a saved `RenovateDeltaIndex` JSON file instead of reading S3 |
| `--out <report.json>`       | Write full structured JSON report                                 |
| `--md <report.md>`          | Write Markdown scorecard report                                   |
| `--judge`                   | Enable cross-model LLM quality judging (`gpt-5.6-sol`)            |
| `--judge-limit <n\|all>`    | Limit how many items are judged (alias: `--judge-sample`)         |
| `--no-http-check`           | Skip live HTTP 200 verification for `bestLinks`                   |
| `--compare <baseline.json>` | Compare results against a prior `--out` report JSON               |
| `--no-exit-fail`            | Exit 0 even if acceptance gates fail                              |

## Acceptance Gates

- **Deterministic**: 100% pass across all 6 checks (`officialNotesPreferred` evaluated over applicable official-blog cohort entries).
- **LLM Quality (`--judge`)**: Mean >= `4.0` on every dimension (`readability`, `usefulness`, `grounding`, `linkQuality`) AND zero items scoring `<= 2` on `readability`, `usefulness`, or `grounding`.
