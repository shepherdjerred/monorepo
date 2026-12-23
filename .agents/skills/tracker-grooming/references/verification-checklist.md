# Post-pass verification & closeout checklist

## 1. Export fresh post-pass snapshots

Run immediately after Wave E finishes (and after retrying any transient timeout
or revision conflict):

```bash
toolkit tracker issue list --team AI --include-archived --limit all --json > "$BASE/post_ai.json"
toolkit tracker issue list --team SJ --include-archived --limit all --json > "$BASE/post_sj.json"
toolkit tracker project list --json > "$BASE/post_projects.json"
toolkit tracker view list --team AI --json > "$BASE/post_views_ai.json"
toolkit forum list --limit 100 --json > "$BASE/post_forum_active.json"
```

## 2. Automated invariant assertions

Verify every invariant programmatically from the fresh exports (not from
in-memory mutation logs):

| Invariant                                                                              | Required Result                                                                                        |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `SJ` baseline revisions (`base_sj` vs `post_sj`)                                       | **0 diffs** (strictly untouched)                                                                       |
| `AI` open issues in `Triage`                                                           | **0**                                                                                                  |
| `AI` open issues missing `project`                                                     | **0**                                                                                                  |
| `AI` closed unarchived issues missing `project`                                        | **0**                                                                                                  |
| `AI` open issues missing `urgency`, `impact`, or `effort`                              | **0**                                                                                                  |
| `AI` open issues with `priority == 0`                                                  | **0**                                                                                                  |
| `AI` open issues with unintended `priorityManual == true`                              | **0**                                                                                                  |
| `AI` open issues with `len(type_labels) != 1`                                          | **0**                                                                                                  |
| `AI` open issues carrying retired dispatch labels (instead of native Tracker dispatch) | **0**                                                                                                  |
| `AI` open issues missing `<Area>: <outcome>` title prefix                              | **0**                                                                                                  |
| `AI` open children whose parent is closed or archived                                  | **0**                                                                                                  |
| `AI` open parents with 100% completed children                                         | **0** (or explicitly justified & narrowed to remaining human/live acceptance with `agent:needs-human`) |
| `AI` saved views live match counts                                                     | **All > 0** (zero broken/empty views)                                                                  |
| Concurrent new intake filed during the pass                                            | Explicitly listed and either triaged or reported                                                       |

## 3. Closeout deliverables

1. **Resolve the grooming Forum thread** (`FM-<N>`) with `--expected-revision`
   and a compact resolution note stating: baseline vs post-pass counts,
   catalog changes, closures (`Done` / `Canceled` / `Duplicate`), new umbrella
   epics and Forum promotions, Forum resolution/link counts, and verified
   invariant results (including `SJ` 0-diff and saved-view counts).
2. **Generate a distribution visual** using `uplot bar -d $'\t' -o -M` for the
   post-pass open `AI` project breakdown.
3. **Publish a Walkthrough / Verification Report** via
   `toolkit artifacts publish` containing:
   - Before vs after metrics table
   - Catalog changes & live saved-view counts
   - `uplot` project distribution chart
   - Full tables of new umbrella epics, Forum promotions, and verified closures
     (`Done`, `Canceled`, `Duplicate` with canonical targets)
   - Forum grooming summary and retained human-gated parents.
