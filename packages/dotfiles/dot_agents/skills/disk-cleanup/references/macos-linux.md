# macOS & Linux Cleanup Reference

Detailed commands, gotchas, and recovery recipes for `macbook`, `karpathy`, and
`jobs` (macOS), plus Linux hosts and cross-platform lossless Git rescue recipes.

## 1. Full-Drive Accounting Commands

```bash
# macOS: real physical APFS usage, free space, and local snapshots
df -h /System/Volumes/Data
diskutil apfs list | grep -E "Capacity|Name:"
diskutil apfs listSnapshots /System/Volumes/Data

# Linux: real free space
df -h /

# OrbStack VM on macOS (invisible to dust/du because macOS TCC blocks Group Containers)
df -h ~/OrbStack
orb list
docker --context orbstack system df -v
for b in $(docker --context orbstack buildx ls --format '{{.Name}}' | awk '{print $1}' | sed 's/\*$//'); do
  echo "=== Builder: $b ==="
  docker --context orbstack buildx du --builder "$b" | tail -n 3
done

# Checkout sprawl & non-checkout buckets on macOS (-x stays on one filesystem)
dust -T 6 -x -d 2 -n 35 -p -r -c -b -P -w 190 \
  ~/.herdr/worktrees ~/git/monorepo ~/.cache ~/.toolkit ~/.tart \
  ~/.gemini ~/.gradle ~/.bun ~/.local ~/Library ~/.rustup

dust -T 6 -x -d 2 -n 30 -p -r -c -b -P -w 190 \
  /private/tmp "${TMPDIR%/}" \
  /System/Volumes/Data/System /System/Volumes/Data/opt \
  /System/Volumes/Data/Applications /System/Volumes/Data/Library

# Linux home breakdown
dust -x -d 1 -n 25 -X .herdr -X git ~
dust -x -d 2 -n 25 ~/.cache ~/.local/share /tmp
```

### Accounting for APFS Clone Sharing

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

## 2. Live Protection Graph Sources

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
   `foreground.cwd` (recursively walking `parent` links).
3. **Active processes without watcher false positives:**
   - **macOS:** Parse `lsof -w -a -d cwd -Fpn` and `lsof -w -u "$USER" -Fpn`,
     excluding **only** `ppid == 1` processes matching
     `(?:\S*/)?git fsmonitor--daemon run(?: .*)?`. Detached fsmonitor daemons
     stay alive in abandoned worktrees and would otherwise protect every
     worktree on disk.
   - **Linux:** Read `/proc/[0-9]*/cwd` (`for p in /proc/[0-9]*/cwd; do [ -r "$p" ] && readlink "$p"; done | sort -u`),
     similarly excluding detached `ppid == 1` `git fsmonitor--daemon run`
     watchers.
   - Exclude your own cleanup PID, and never let a process with CWD `~`
     prefix-match worktrees under `~`.
4. **Transitive agent ownership:**
   - `toolkit agent ls --machine <host> --limit 200 --json` (or per harness
     `--harness <claude-code|codex|antigravity>`) — walk `parentKey` -> `key`
     edges from any terminal in live/panes or direct CWD, plus any unended
     `active`/`working`/`idle` agent. Hold if the registry is unreachable or
     truncated.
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
     (keep active or `<24h` trees; inspect parent `transcript.jsonl` mtime).
5. **External holds:**
   - Open PR branches:
     `gh pr list --repo shepherdjerred/monorepo --state open --limit 1000 --json headRefName,number`
   - Running container bind mounts (a container can mount a worktree with no
     local shell CWD inside it):

     ```bash
     for cid in $(docker --context orbstack ps -q); do
       docker --context orbstack inspect --format '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' "$cid"
     done
     ```

   - Active Tend leases: `toolkit tend lease list --json` (when using
     `toolkit tend worktrees --worktree-min-age 0s` for wider dry runs, protect
     paths outside the approved sweep with temporary `toolkit tend lease`
     entries and release them afterward).
   - Open Forum notices: `toolkit forum list --limit 100 --json` (extract paths
     referenced in open `kind == "notice"` threads).
   - Git-locked worktrees (`locked` attribute in `git worktree list --porcelain -z`).
6. **Main-repo nested-expansion boundary:**
   Nested worktrees inside an open feature worktree (e.g.
   `renovate-dependency-plan/.claude/worktrees/*`) protect their parent while
   any child is protected, and an open parent protects its children. Do **not**
   let `~/git/monorepo` itself auto-protect unrelated
   `~/git/monorepo/.claude/worktrees/*`.

### Detecting Resolved-Incident `hc` Terminal Zombies

Background incident commanders (`brim --provider muse`) can stay alive after an
incident closes, keeping `incident-inc-*` worktrees protected indefinitely:

```bash
# toolkit incident check exits 10 when open incidents exist; capture stdout and check rc
out="$(toolkit incident check --json)"
rc=$?
# rc == 0 (no open incidents) or rc == 10 (open incidents in $out); fail on other codes
```

Compare every registered `incident-inc-<N>` worktree against the open incident
IDs and open Herdr UI panes. Never kill terminals without user confirmation;
once approved, re-verify the incident is still closed and not in any UI pane,
close the deduplicated local `hc` address (`hc kill <addr>` then `hc rm <addr>`),
and remove the worktree with the standard rescue check.

## 3. Fast Candidate Classification (Avoiding Hangs)

- **Do not** run `git status --ignored=matching` across 100+ worktrees — it
  walks `node_modules` and hangs. Reserve `--ignored=matching` for inspecting a
  single worktree.
- Use `git --no-optional-locks -c core.fsmonitor=false status --porcelain=v1`
  for tracked/untracked state, and a shallow Python `os.scandir` check at the
  worktree root for sensitive local data (`.env*` excluding `.env.example`,
  `*.tfstate*`, `*.sqlite*`, `*.db`, `*.pem`, `*.key`, `*.p12`, `*.dump`,
  `*.sql`, archives). Local Terraform/OpenTofu state (`terraform.tfstate*`) is
  irreplaceable and must hold the checkout.
- Check squash-merged and closed PRs with
  `gh pr list --state all --head <branch> --json number,state,mergedAt` so
  squash-merged branches are not misclassified as unmerged.
- Use `max(tend_age_hours, dir_mtime_hours)` for effective age: deleting
  `node_modules` in an earlier pass bumps directory `mtime` to `0h` even on
  weeks-old retired worktrees.

## 4. Lossless Git Rescue Recipes

### Dirty Registered Worktree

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

git -C "$WT" fsmonitor--daemon stop
git -C ~/git/monorepo -c core.fsmonitor=false worktree remove --force -- "$WT"
```

### Clean Unmerged Worktree

- **Named branch:** Verify
  `git -C ~/git/monorepo rev-parse --verify "refs/heads/$BR"`, stop fsmonitor,
  then `git worktree remove -- "$WT"`. Git keeps the branch and all commits.
- **Detached HEAD not on `origin/main`:**
  `git -C ~/git/monorepo update-ref "refs/rescue/cleanup-$(date +%Y%m%d)/wt-$SLUG" "$HEAD_SHA"`
  and verify before `git worktree remove`.

### Standalone Clone (`~/.cache`, `/private/tmp`, `$TMPDIR`)

`git fetch <local_clone> <raw_sha>:<ref>` fails on dangling `commit-tree` SHAs.
Point a temporary ref in the clone at `$SAVE_SHA` first, then fetch that ref:

```bash
git -C "$CLONE" update-ref refs/rescue-export/tmp "$SAVE_SHA"
REF="refs/rescue/cleanup-$(date +%Y%m%d)/sa-$SLUG"
git -C ~/git/monorepo fetch --no-tags "$CLONE" "refs/rescue-export/tmp:$REF"
test "$(git -C ~/git/monorepo rev-parse --verify "$REF")" = "$SAVE_SHA"
git -C "$CLONE" fsmonitor--daemon stop
```

If a `--shared` clone fails `read-tree` or `fetch` because its sibling alternate
object directory was already removed, skip automatic deletion during the bulk
pass; on explicit follow-up approval, copy modified files into
`~/.local/state/disk-cleanup-patches/<slug>/` before removing the directory.

### Multi-Entry Stashes & Old Cleanup Archive Compaction

- Before removing a standalone clone (e.g. Renovate checkouts) or compacting
  prior `~/.local/state/worktree-cleanup/*` archives, inspect `git stash list`
  and preserve every stash entry in order alongside branch tips.
- Compact large archived Git pack stores into verified bundles against
  `~/git/monorepo` (`git bundle verify` and confirm unique objects restore
  before removing redundant packs). Leave any shallow archive intact if
  recovery verification fails.
- Record removed paths, rescue refs, and verified bundles in a run manifest
  under `~/.local/state/worktree-cleanup/<run-id>/manifest.json`.

## 5. Safe Cache & Platform Trims (Opt-In)

### OrbStack Docker (Preserve Warm Build Volumes & Experimental Builders)

Always inspect `docker --context orbstack system df -v` before pruning: local
volumes like `e2e-affected-bun-cache`, `monorepo-bun-cache`,
`scout-desktop-linux-target`, `supflake-target`, and
`tasknotes-windows-cross-nuget` are intentional build caches — **never** run
`docker volume prune` or `docker system prune --volumes` blindly.

```bash
# Prune unused images >24h old + dangling images
docker --context orbstack image prune -a --filter "until=24h" --force
docker --context orbstack image prune --force

# Cap only the default orbstack Buildx builder (keeps w13-* builders intact)
docker --context orbstack buildx prune --builder orbstack --max-used-space 25000000000 --force
```

### Turborepo `.turbo/cache` Eviction & Remote Cache

Root `turbo.json` configures native local eviction (`cacheMaxAge: "14d"`,
`cacheMaxSize: "15GB"`), and developer shells (`macbook`, `karpathy`,
`desktop`) route Turborepo through `toolkit turbo` (`TURBO_BINARY_PATH`) with
read-only remote cache (`ci-cache.tailnet-1a49.ts.net`,
`TURBO_CACHE=local:rw,remote:r`, 8 s timeout), so local `.turbo/cache` entries
are safely refetchable from CI.

- **Native eviction caveat:** Turborepo's evictor runs in a background thread
  during `local:rw` writes and exits as soon as `turbo run` completes. A
  multi-second `local:rw` task (e.g. `typecheck`/`lint`) auto-evicts a 100+ GiB
  cache down to `15 GB`, whereas `--cache=remote:r` (no local writes) or
  sub-second `FULL TURBO` hits do not complete eviction.
- **Manual oldest-first fallback:** Check `du -sh .turbo/cache` first. If the
  cache is still oversized (older checkout or no recent `local:rw` build), cap
  it directly to `15 GB` (`15_000_000_000` bytes) to match `turbo.json`:
  - Group files in `.turbo/cache` by leading hash prefix (`<hash>.tar.zst`,
    `<hash>-meta.json`, `<hash>-manifest.json`).
  - Sort complete groups by newest `mtime` ascending (oldest first).
  - Unlink complete groups until remaining bytes `<= 15_000_000_000`, skipping
    any group modified in the last 10 minutes so active runs are never
    disturbed.

### Other macOS / Linux Surfaces

| Surface | Inspection | Safe Handling |
| --- | --- | --- |
| APFS local Time Machine snapshots | `tmutil listlocalsnapshots /` | Ask before thinning (`tmutil thinlocalsnapshots / ...`) |
| Xcode DerivedData & retired Simulators | `dust -d 2 ~/Library/Developer` and `xcrun simctl list devices -j` | `DerivedData` and `xcrun simctl delete unavailable` are rebuildable; also audit per-UDID `du -sh ~/Library/Developer/CoreSimulator/Devices/*` for retired project test devices (e.g. old `Facet Live Sync` simulators still marked "available" holding 30+ GiB of file-private APFS blocks), verify `Shutdown` + idle, and remove by exact UDID while keeping standard devices and iOS runtimes |
| Orphaned Chrome / Canary code-signing clones | `dust -d 2 ~/Library/Caches` / `CodeSignClone` | APFS-shared copies can show 80+ GiB nominal in `dust` with smaller per-file private allocation; check Chrome/Canary processes and `lsof` before removing orphaned signing copies, preserving browser profiles and `.app` bundles |
| Idle temp media fixtures & nested e2e clones | `dust -d 1 "${TMPDIR%/}"` (`media-file-activity-*`) and worktree `.turbo`/e2e scratch dirs | Fast zero-risk headroom after confirming no open file handles via `lsof` |
| macOS Aerial Wallpapers | `~/Library/Application Support/com.apple.wallpaper/Store/Index.plist` | Check whether `Shuffle All Aerials` is enabled before flagging ~20 GiB of aerial videos as unused bloat |
| Retained inactive worktrees (APFS dedup) | `toolkit tend` APFS dedup preview | Deduplicate shared blocks on worktrees that must stay on disk |
| Homebrew old kegs & downloads | `brew cleanup -n` | Keep warm caches unless low; `brew cleanup --prune=14` removes old versions only |
| Finished Antigravity scratch dirs | `dust -d 1 -n 15 ~/.gemini/antigravity-cli/brain` | Check `transcript.jsonl` mtime; ask before removing non-trivial outputs |

## 6. Verification & Closeout Checklist

- Record `df -h /System/Volumes/Data` and `diskutil apfs list` (or `df -h /`)
  before and after each phase.
- Confirm all open Herdr spaces on `mac-current` and `desktop` still exist on
  disk (`missing=[]`).
- Confirm rescue refs exist
  (`git -C ~/git/monorepo for-each-ref refs/rescue/cleanup-YYYYMMDD/ | wc -l`).
- Confirm preserved Docker volumes (`docker --context orbstack volume ls`) and
  untouched opt-in caches (`~/.tart`, `~/.gradle`, etc.) remain intact.
- Resolve the scoped Tracker Forum thread with `--expected-revision <N>`.
- Present final before/after tables using `duckdb -markdown`.
