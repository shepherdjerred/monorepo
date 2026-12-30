# FreeHand Research Mode Playbook

Use this workflow whenever Research Mode (`Quick`, `Standard`, or `Deep`) is enabled or Jerred requests a multi-source, citation-verified investigation.

## Tier Budgets & Scaling

| Tier         | Turn Step Budget | Target Parallel Workers | Per-Worker `--max-steps` | Plan Approval (`update_plan`)              |
| ------------ | ---------------- | ----------------------- | ------------------------ | ------------------------------------------ |
| **Quick**    | >= 30            | 1–2                     | 8                        | Live checklist (`awaitApproval: false`)    |
| **Standard** | >= 65            | 3–5                     | 12                       | Pause for approval (`awaitApproval: true`) |
| **Deep**     | >= 120           | 5–8                     | 18                       | Pause for approval (`awaitApproval: true`) |

Scale effort to the question: do not spawn 6 workers for a narrow lookup, and do not try to do an entire multi-angle Deep investigation sequentially in the orchestrator loop.

---

## Phase A: Optional Single-Round Clarification (`ask_user`)

- Before launching heavy research, check whether the request has genuine ambiguity across **scope**, **decision criteria**, **timeframe**, **audience/depth**, or **constraints** (budget, platform, geography, privacy).
- If ambiguous, run **at most 1 round** of `ask_user` (1–4 crisp questions, 2–5 options each, marking the strongest default `recommended: true`).
- If the prompt is already unambiguous or Jerred asked you to dive straight in, **skip `ask_user`** immediately.

---

## Phase B: Editable Research Plan (`update_plan`)

- Publish a structured, scannable plan with 4–8 steps covering:
  1. Broad landscape scan
  2. Each parallel worker track (named clearly so Jerred can add/remove/redirect tracks)
  3. Cross-source synthesis & comparison
  4. Explicit citation & claim verification pass
  5. Final report assembly, Artifacts publish & attachment
- Pass `awaitApproval: true` in **Standard** and **Deep** modes (unless Jerred already confirmed the exact plan or explicitly opted out of pausing). Pass `awaitApproval: false` in **Quick** mode.
- If Jerred edits step titles or adds a comment on approval, follow the edited plan exactly. Update step statuses (`in_progress` -> `done`) as you advance through phases.

---

## Phase C: Broad-to-Narrow Query & Primary-Source Strategy

1. **Landscape First**: Run 1–2 short, broad `web_search` queries (3–6 keywords) directly in the orchestrator to map terminology, canonical product/paper names, release timelines, and authoritative domains before delegating.
2. **Primary Over Secondary**: Prioritize primary evidence:
   - Official documentation, RFCs, standards, changelogs, release notes, and source repositories
   - Peer-reviewed papers, preprints, benchmark suites, and official datasets
   - Government/regulatory filings, SEC/financial reports, and direct first-party announcements
   - Avoid relying on SEO summaries, listicles, or undated blog posts when a primary source exists.
3. **Read Full Pages**: Use `web_fetch` / `url_context` (or `lightpanda` / `python` for structured extraction) to inspect primary pages directly rather than copying search snippets.

---

## Phase D: Parallel Worker Fan-Out (`iris-ask`)

Decompose the investigation into **orthogonal, non-overlapping angles**. Every worker prompt must specify:

- The exact sub-question and scope boundary (what to cover and what _not_ to duplicate)
- Preferred primary sources and recency constraints
- Expected output format (bulleted findings, structured tables, exact figures/dates, and verbatim source URLs)

Run workers in parallel in a single `bash` call with background jobs (`&`) and `wait`, saving full findings into `$IRIS_SCRATCH/research/findings/`:

```bash
mkdir -p "$IRIS_SCRATCH/research/findings"

iris-ask --label "Official specs & architecture" \
  --out-file research/findings/specs.md \
  --max-steps 12 \
  "Investigate the architecture and official specs of <topic>. Prioritize primary docs and changelogs. Include exact version numbers, dates, and full source URLs for every claim." &

iris-ask --label "Benchmarks & empirical data" \
  --out-file research/findings/benchmarks.md \
  --max-steps 12 \
  "Find primary benchmarks, latency/cost measurements, and methodology for <topic>. Distinguish vendor numbers from independent evaluations. Cite exact URLs and test dates." &

iris-ask --label "Risks, trade-offs & field reports" \
  --out-file research/findings/tradeoffs.md \
  --max-steps 12 \
  "Investigate production failure modes, limitations, pricing cliffs, and migration pain points for <topic>. Cite GitHub issues, postmortems, or engineering blogs with exact URLs and dates." &

wait
```

### Worker Flags & Context Hygiene

- Native provider web search/fetch is **enabled by default** in `iris-ask`. Pass `--no-web` only for offline/local-only sub-tasks (e.g., analyzing local files or personal data).
- `--label "<title>"` streams live worker status, step count, source count, and token usage to the Iris Research Workbench.
- `--out-file research/findings/<slug>.md` writes the complete worker report atomically inside `$IRIS_SCRATCH/` and returns only a **compact 600-character preview** to stdout. This keeps the orchestrator's context small, preserves 90–95% prompt-cache hit rates, and avoids `[meter]` `xl_cliff` surcharges.
- During synthesis, inspect `$IRIS_SCRATCH/research/findings/*.md` with focused `python` or `bash` reads rather than dumping giant raw HTML into context. If `[meter]` warns you are approaching `xl_cliff`, prune stale intermediate tool outputs via `context.json` before synthesizing.
- If a worker errors or uncovers a crucial follow-up angle, run one targeted follow-up worker (or verify the gap directly) rather than silently dropping the angle.

---

## Phase E: Synthesis & Explicit Citation Verification Pass

1. **Draft the Report**: Synthesize all worker findings into `$IRIS_SCRATCH/research/report.md` with clear sections:
   - Executive Summary & Bottom-Line Recommendation
   - Comparison Matrix / Key Evidence Table
   - Detailed Findings by Theme (with inline Markdown links `[Source Title](https://...)`)
   - Conflicts, Limitations & Open Questions
   - Complete Sources Reference List
2. **Mandatory Citation Verification Pass**: Treat verification as an explicit, non-skippable step before delivery:
   - Check every factual claim, statistic, benchmark, version number, date, quote, and URL in `report.md` against `$IRIS_SCRATCH/research/findings/*.md` and primary retrieved pages.
   - Verify every cited URL actually appeared in retrieved evidence and directly supports the exact sentence attached to it. **Never fabricate, reconstruct from memory, or extrapolate URLs, numbers, or quotes.**
   - If two sources conflict, report **both** values with each source's authority and publication date instead of silently picking one.
   - If a sub-question lacks authoritative evidence, explicitly state the gap and what remains unverified.
   - Use `python` if helpful to verify URL coverage, check arithmetic/percentages, and ensure no broken citation links remain in `report.md`.

---

## Phase F: Delivery

1. Ensure the verified full report is saved at `$IRIS_SCRATCH/research/report.md`.
2. **Publish to Tailnet Artifacts (Preferred)**: For completed multi-section research reports, publish `$IRIS_SCRATCH/research/report.md` to the tailnet **Artifacts** review service so Jerred gets a clean, shareable reading and review view:

   ```bash
   toolkit artifacts publish "$IRIS_SCRATCH/research/report.md"
   ```

   Capture the returned review URL and surface it prominently as a clickable link at the top of your reply (if `toolkit artifacts publish` is unavailable in the current environment, continue cleanly with the inline Workbench attachment below).

3. **Attach for Inline Workbench Reading**: Also call `attach_file` on `$IRIS_SCRATCH/research/report.md` (and any compiled `.pdf` or chart artifacts) with clear names and captions. Attached Markdown, text, data, and PDF reports open directly inside Iris's inline Workbench reader without requiring a download.
4. **Optional Typst PDF**: For Deep reports or shareable briefs with dense tables/charts, optionally author `$IRIS_SCRATCH/research/report.typ`, compile with `typst compile`, and visually spot-check rendered pages (`pdftoppm -png -r 150` + `context.json` image inspection) before attaching.
5. Mark all remaining `update_plan` steps `done`.
6. Reply inline with a **concise, high-signal executive summary** containing:
   - The clickable **Artifacts** review URL prominently at the top of the reply (when published)
   - The direct answer / recommendation up front
   - Key verified takeaways with inline clickable Markdown citations
   - Notable trade-offs, conflicting data, or evidence gaps
   - A note pointing to the attached full report (clickable to open directly inside Iris's inline Workbench Markdown reader) and scratch findings if Jerred wants to inspect raw notes.
