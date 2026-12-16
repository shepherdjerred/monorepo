# Disk Cleanup Reference

Detailed commands, gotchas, and recovery recipes for the `disk-cleanup` skill.

## 1. Full-drive accounting commands

```bash
# Real physical APFS usage, free space, and snapshots
df -h /System/Volumes/Data
diskutil apfs list | grep -E "Capacity|Name:"
diskutil apfs listSnapshots /System/Volumes/Data

# OrbStack VM (invisible to dust/du because macOS TCC blocks Group Containers)
df -h ~/OrbStack
orb list
docker --context orbstack system df -v
for b in $(docker --context orbstack buildx ls --format '{{.Name}}' | awk '{print $1}' | sed 's/\*$//'); do
  echo "=== Builder: $b ==="
  docker --context orbstack buildx du --builder "$b" 2>&1 | tail -3
done

# Checkout sprawl & non-checkout buckets (use -x to stay on one filesystem)
dust -T 6 -x -d 2 -n 35 -p -r -c -b -P -w 190 \
  ~/.herdr/worktrees ~/git/monorepo ~/.cache ~/.toolkit ~/.tart \
  ~/.gemini ~/.gradle ~/.bun ~/.local ~/Library ~/.rustup

dust -T 6 -x -d 2 -n 30 -p -r -c -b -P -w 190 \
  /private/tmp "${TMPDIR%/}" \
  /System/Volumes/Data/System /System/Volumes/Data/opt \
  /System/Volumes/Data/Applications /System/Volumes/Data/Library
```

### Accounting for APFS clone sharing

`bun install` and APFS copies clone files copy-on-write. `dust` counts shared
blocks under every directory that references them, so the sum of `dust` sizes
across hundreds of worktrees can exceed the physical drive size.

- Estimate real physical checkout footprint as:
  `Data_volume_used - sum(non_checkout_unique_pools)`.
- Deleting a small fraction of worktrees frees little space if remaining clones
  still reference the same blocks; physical free space drops sharply once the
  bulk of retired checkouts across all sprawl locations are removed.
- Always report reclaimed space from before/after `df` / `diskutil apfs list`,
  never from `dust` deltas alone.

## 2. Live protection graph sources

Combine all of the following before treating any checkout as unused:

1. **Herdr UI spaces (both clients):**
   ```bash
   hc exec --on mac-current --timeout 12 -- herdr-app ls
   hc exec --on desktop --timeout 12 -- herdr-app ls
   ```
   Filter `spaces` by `machine == "<current-host>"`. Protect every open space
   `folder` and every pane's terminal address (including idle/errored panes).
2. **Live `hc` terminals:** `hc ls --all --json`, then `hc get --json <addr>`
   for each live local terminal (`t[0-9a-z]+`) to capture both `cwd` and
   `foreground.cwd`.
3. **Active processes without watcher false positives:**
   Exclude only `ppid == 1` processes matching
   `(?:\S*/)?git fsmonitor--daemon run(?: .*)?` when parsing
   `lsof -w -a -d cwd -Fpn` and `lsof -w -u "$USER" -Fpn`. Detached fsmonitor
   daemons stay alive in abandoned worktrees and would otherwise protect every
   worktree on disk.
4. **Transitive agent ownership:**
   - `toolkit agent ls --machine <host> --harness <claude-code|codex|antigravity> --limit 100 --json`
     (walk `parentKey` -> `key` edges from any terminal in live/panes or direct
     cwd).
   - Claude subagents: `~/.claude/projects/*/*/subagents/agent-*.meta.json` and
     sibling `.jsonl` (`worktreePath`, `inheritedWorktreePath`, `cwd`).
   - Claude teams: `~/.claude/teams/*/config.json` (`leadSessionId`,
     `members[].cwd`).
   - Codex threads: read-only SQLite query on `~/.codex/state_5.sqlite`:
     ```sql
     SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges
     UNION
     SELECT attached_thread_parent_id, id FROM threads
     WHERE attached_thread_parent_id IS NOT NULL;
     ```
   - Antigravity worktrees: `~/.gemini/antigravity-cli/worktrees/<conv-id>/*`
     (keep active or `<24h` trees).
5. **External holds:**
   - Open PR branches:
     `gh pr list --repo shepherdjerred/monorepo --state open --limit 1000 --json headRefName,number`
   - Active Tend leases: `toolkit tend lease list --json`
   - Open Forum notices: `toolkit forum list --limit 100 --json` (extract paths
     referenced in open `kind == "notice"` threads, e.g. `FM-250`, `FM-884`).
   - Git-locked worktrees (`locked` attribute in `git worktree list --porcelain -z`).
6. **Main-repo nested-expansion boundary:**
   Nested worktrees inside an open feature worktree (e.g.
   `renovate-dependency-plan/.claude/worktrees/*`) should protect their parent
   while any child is protected, and an open parent protects its children. Do
   **not** let `~/git/monorepo` itself auto-protect all unrelated
   `~/git/monorepo/.claude/worktrees/*`.

### Detecting resolved-incident `hc` terminal zombies

Background incident commanders (`brim --provider muse`) can stay alive after an
incident closes, keeping `incident-inc-*` worktrees protected indefinitely:

```bash
# Note: toolkit incident check exits 10 when open incidents exist; capture stdout and check rc
out="$(toolkit incident check --json)"
rc=$?
# rc == 0 (no open incidents) or rc == 10 (open incidents in $out); fail on other codes
```

Compare every registered `incident-inc-<N>` worktree against the open incident
IDs and open Herdr UI panes. Never kill terminals without user confirmation;
once approved, re-verify the incident is still closed and not in any UI pane,
close the deduplicated local `hc` address (`hc kill <addr>` then `hc rm <addr>`),
and remove the worktree with the standard rescue check.

## 3. Fast candidate classification (avoiding hangs)

- **Do not** run `git status --ignored=matching` across hundreds of worktrees —
  it walks `node_modules` and hangs.
- Use `git --no-optional-locks -c core.fsmonitor=false status --porcelain=v1`
  for tracked/untracked state, and a shallow Python `os.scandir` check at the
  worktree root for sensitive local data (`.env*` excluding `.env.example`,
  `*.sqlite*`, `*.db`, `*.pem`, `*.key`, `*.p12`, `*.dump`, `*.sql`, archives).
- Use `max(tend_age_hours, dir_mtime_hours)` for effective age: deleting
  `node_modules` in an earlier pass bumps directory `mtime` to `0h` even on
  weeks-old retired worktrees.

## 4. Lossless Git rescue recipes

### Dirty registered worktree

Create a lossless commit capturing `HEAD` + staged, unstaged, and untracked
non-ignored files using a temporary `GIT_INDEX_FILE` (never mutates the real
index or any branch):

```bash
IDX="$(mktemp -u /tmp/rescue-XXXXXX.idx)"
HEAD_SHA="$(git --no-optional-locks -C "$WT" rev-parse HEAD)"
GIT_INDEX_FILE="$IDX" git --no-optional-locks -c core.fsmonitor=false -C "$WT" read-tree "$HEAD_SHA"
GIT_INDEX_FILE="$IDX" git --no-optional-locks -c core.fsmonitor=false -C "$WT" add -A
TREE_SHA="$(GIT_INDEX_FILE="$IDX" git --no-optional-locks -c core.fsmonitor=false -C "$WT" write-tree)"
RESCUE_SHA="$(GIT_INDEX_FILE="$IDX" git --no-optional-locks -c core.fsmonitor=false -C "$WT" commit-tree "$TREE_SHA" -p "$HEAD_SHA" -m "Rescue snapshot of $WT")"
rm -f "$IDX"

REF="refs/rescue/cleanup-$(date +%Y%m%d)/wt-$SLUG"
git -C ~/git/monorepo update-ref "$REF" "$RESCUE_SHA"
test "$(git -C ~/git/monorepo rev-parse --verify "$REF")" = "$RESCUE_SHA"

if git -C "$WT" fsmonitor--daemon status >/dev/null 2>&1; then
  git -C "$WT" fsmonitor--daemon stop
fi
git -C ~/git/monorepo -c core.fsmonitor=false worktree remove --force -- "$WT"
```

### Clean unmerged worktree

- **Named branch:** verify `git -C ~/git/monorepo rev-parse --verify "refs/heads/$BR"`,
  stop fsmonitor, then `git worktree remove -- "$WT"`. Git keeps the branch and
  all its commits.
- **Detached HEAD not on `origin/main`:** `git -C ~/git/monorepo update-ref
  "refs/rescue/cleanup-$(date +%Y%m%d)/wt-$SLUG" "$HEAD_SHA"` and verify before
  `git worktree remove`.

### Standalone clone (`~/.cache`, `/private/tmp`, `$TMPDIR`)

`git fetch <local_clone> <raw_sha>:<ref>` fails on dangling `commit-tree` SHAs.
Point a temporary ref in the clone at `$SAVE_SHA` first, then fetch that ref:

```bash
git -C "$CLONE" update-ref refs/rescue-export/tmp "$SAVE_SHA"
REF="refs/rescue/cleanup-$(date +%Y%m%d)/sa-$SLUG"
git -C ~/git/monorepo fetch --no-tags "$CLONE" "refs/rescue-export/tmp:$REF"
test "$(git -C ~/git/monorepo rev-parse --verify "$REF")" = "$SAVE_SHA"
if git -C "$CLONE" fsmonitor--daemon status >/dev/null 2>&1; then
  git -C "$CLONE" fsmonitor--daemon stop
fi
```

If a `--shared` clone fails `read-tree` or `fetch` because its sibling alternate
object directory was already removed, skip automatic deletion during the bulk
pass; on explicit follow-up approval, copy modified files into
`~/.local/state/disk-cleanup-patches/<slug>/` before removing the directory.

## 5. Safe cache trims (opt-in)

### OrbStack Docker (preserve warm build volumes & experimental builders)

Always inspect `docker --context orbstack system df -v` before pruning: local
volumes like `e2e-affected-bun-cache`, `monorepo-bun-cache`,
`scout-desktop-linux-target`, `supflake-target`, and `tasknotes-windows-cross-nuget`
are intentional build caches — **never** run `docker volume prune` or
`docker system prune --volumes` blindly.

```bash
# Prune unused images >24h old + dangling images
docker --context orbstack image prune -a --filter "until=24h" --force
docker --context orbstack image prune --force

# Cap only the default orbstack Buildx builder (keeps w13-* builders intact)
docker --context orbstack buildx prune --builder orbstack --max-used-space 25000000000 --force
```

### Turborepo `.turbo/cache` oldest-first cap

Turborepo's `TURBO_CACHE_MAX_SIZE` evicts in a background thread that stops as
soon as `turbo run` exits, so a 1–2s single-package task evicts only a small
slice of a 100+ GiB cache. For a reliable one-time cap to e.g. 30 GB:

- Group files in `.turbo/cache` by leading hash prefix (`<hash>.tar.zst`,
  `<hash>-meta.json`, `<hash>-manifest.json`).
- Sort complete groups by newest `mtime` ascending (oldest first).
- Unlink complete groups until remaining bytes `<= 30_000_000_000`, skipping
  any group modified in the last 10 minutes so active runs are never disturbed.

## 6. Verification and closeout checklist

- Record `df -h /System/Volumes/Data` and `diskutil apfs list` before and after
  each phase.
- Confirm all open Herdr spaces on `mac-current` and `desktop` still exist on
  disk (`missing=[]`).
- Confirm rescue refs exist (`git -C ~/git/monorepo for-each-ref
  refs/rescue/cleanup-YYYYMMDD/ | wc -l`).
- Confirm preserved Docker volumes (`docker --context orbstack volume ls`) and
  untouched opt-in caches (`~/.tart`, `~/.gradle`, etc.) remain intact.
- Resolve the scoped Tracker Forum thread with `--expected-revision <N>`.
- Present final before/after tables using `duckdb -markdown`.
