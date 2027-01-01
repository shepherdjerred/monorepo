# Rubric & mutation recipes

## 1. Catalog governance

### Projects

- Map every workspace in `packages/README.md` to one unambiguous project slug.
- Never archive or repurpose a project that holds `SJ` issues (`continuous-ops`,
  `hermes`, etc.) without explicit authorization.
- Keep `developer-experience` narrow (agent harnesses, Herdr, local browser,
  dotfiles, worktree lifecycle, local host ergonomics) — route CI, Toolkit,
  The Storm/`mc-harness`, Ops Consoles, Websites, and AI Platform issues to
  their owning projects.

Create or update projects via `toolkit tracker api`:

```bash
toolkit tracker api projects.create --mutation --input-json '{"slug":"...","name":"...","color":"#F97316","description":"..."}' --json
toolkit tracker api projects.update --mutation --input-json '{"slug":"...","description":"..."}' --json
```

### Labels (`AI` team)

- **Type (required, mutually exclusive — exactly 1 per open issue):**
  `Bug`, `Feature`, `Improvement`.
- **Disposition (verified only):**
  - `agent:needs-human`: human decision, OS/TCC grant, physical device
    enrollment, external portal/billing approval, or authorized cutover.
  - Do not use labels for agent dispatch or dependency holds. Queueing work for
    autonomous agents uses native Tracker dispatch (`dispatch.enqueue`, the
    Issue Detail **Agent** section, or `toolkit agent dispatch`) rather than
    labels; dependency holds use native `blocks`/`blocked-by` relations.
- **Cross-cutting filters:** `browser-feedback`, `flaky`, `windows`, `security`. Never reintroduce
  legacy `Urgency:*`, `Impact:*`, `Effort:*`, or `area:*` labels.

```bash
toolkit tracker label create --team AI --name flaky --color '#F59E0B' --json
```

### Saved views (`AI` team)

- Verify every view returns non-empty live results and uses valid UI icons from
  `packages/tracker/src/client/saved-views/view-icons.tsx` (`list`, `star`,
  `flame`, `bug`, `rocket`, `target`, `inbox`, `calendar`, `user`, `zap`,
  `flag`, `bookmark`, `layers`) and valid `ViewParamsSchema` keys from
  `packages/tracker/src/shared/schema.ts`.
- Standard AI suite: `High Urgency` (`flame`), `Top Voted Friction` (`star`),
  `Quick Wins (XS–S)` (`rocket`), `Active Work` (`zap`), `Needs Human` (`user`).

```bash
toolkit tracker api views.update --mutation --input-json '{"id":"<uuid>","name":"...","icon":"flame","teamKey":"AI","params":{...}}' --json
toolkit tracker api views.create --mutation --input-json '{"name":"...","icon":"zap","teamKey":"AI","params":{...}}' --json
toolkit tracker api views.reorder --mutation --input-json '{"ids":["<id1>","<id2>",...]}' --json
```

## 2. Issue triage, titles & descriptions

- **Priority derivation:** Set native `urgency` (`high|medium|low`), `impact`
  (`high|medium|low`), `effort` (`xs|s|m|l|xl`), and pass `--priority auto`
  whenever `priorityManual` is true or `priority == 0`. Tracker computes
  priority from `impact × urgency` plus automatic vote boosts (`+1` at 3+,
  `+2` at 8+, `+3` at 20+ votes).
- **Titles:** Enforce `<Area>: <concise symptom or outcome>` across all open
  issues (e.g., `Delivery: ...`, `The Storm: ...`, `Toolkit pr land: ...`).
- **Partial progress:** When source commits landed on `main` but live
  deployment, runtime observation, or human approval remains, keep the issue
  open, rewrite title and description to state what shipped (citing PR/SHA) and
  narrow scope strictly to what remains, and adjust `effort` downward.
- **Active queue states:**
  - `In Review`: an open ready PR exists for the issue.
  - `In Progress`: active draft PR, active Forum workstream, or active coding.
  - `Todo`: queued next or awaiting concrete human/live acceptance after code
    has already landed (pair with `agent:needs-human` when human-gated).
  - `Backlog`: triaged open work not actively in flight (`Triage` drains to 0).

## 3. Hierarchy, duplicates & typed relations

- **Epics:** Attach related standalone open issues to existing umbrella epics;
  create a new umbrella epic only when `>= 5` coherent open issues benefit.
  Keep intentional cross-project epics documented (`AI-1711`, `AI-1258`, etc.),
  and repair accidental project mismatches.
- **Duplicates:** Always execute in this exact order:
  1. Roll unique repro details, file paths, and vote count onto the canonical
     issue via `toolkit tracker issue comment add <CANON> --body-file <path>`
     (or description update).
  2. Create native link: `toolkit tracker issue relate <DUP> <CANON> --type duplicate`.
  3. Close duplicate with evidence comment and `--state Duplicate --expected-revision <N>`.
- **Typed relations:** Use `toolkit tracker issue relate <A> <B> --type <blocks|blocked-by|related|duplicate>`.

## 4. Diff-minimal issue mutations & concurrency safety

Always fetch fresh revisions before mutating and compute minimal diffs per
issue so clean issues are skipped without bumping revisions:

```bash
toolkit tracker issue update <ID> \
  --expected-revision <N> \
  --state Backlog \
  --project <slug> \
  --urgency medium --impact high --effort s --priority auto \
  --add-label Bug --add-label windows \
  --parent <EPIC-ID> \
  --title "<Area>: <concise outcome>" \
  --description-file <tmp.md> --json
```

Pass descriptions and comments via `--description-file` / `--body-file` (never
large inline shell strings). On a revision conflict or transient client timeout,
re-read with `toolkit tracker issue view <ID> --json` and retry once.

## 5. Forum grooming rubric

- **`notice`:** Never resolve while its exit condition is unsatisfied or a
  safety hold (e.g., worktree reap hold, live qualification window, open PR
  landing lock) is still active. Link related `AI` issues if missing.
- **`question`:** If a reply answers it, accept the reply (`toolkit forum accept
  <FM-N> <REPLY_UUID>`), link relevant `AI` issues, and resolve with evidence.
- **`discussion`:** Resolve when all referenced PRs are merged/closed and linked
  issues are `Done`, or when superseded by a newer thread. Keep ongoing
  multi-week program threads open. Before resolving a thread that contains an
  uncaptured follow-up with no open `AI` issue, create and link the `AI` issue
  first (`toolkit tracker issue create` + `toolkit forum link <FM-N> <AI-N>`).

```bash
toolkit forum link <FM-N> <AI-N>
toolkit forum accept <FM-N> <REPLY_UUID>
toolkit forum resolve <FM-N> --expected-revision <N> --note "<PR/commit/issue proof>" --json
```
