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
# Scan ~/git (not only ~/git/monorepo) so sibling ~/git/monorepo-* worktrees
# are never missed. Prefer multithreaded dust over single-threaded `du -sk`
# across 40+ worktrees.
dust -T 6 -x -d 2 -n 35 -p -r -c -b -P -w 190 \
  ~/.herdr/worktrees ~/git ~/.cache ~/.local/state ~/.toolkit ~/.tart \
  ~/.gemini ~/.gradle ~/.bun ~/.local/share ~/Library ~/.rustup ~/.codex

dust -T 6 -x -d 2 -n 30 -p -r -c -b -P -w 190 \
  /private/tmp "${TMPDIR%/}" \
  /System/Volumes/Data/System /System/Volumes/Data/opt \
  /System/Volumes/Data/Applications /System/Volumes/Data/Library \
  /System/Volumes/Data/private/var/folders /System/Volumes/Data/Users/Shared

# TCC-blocked Trash (CLI du/dust fail with Operation not permitted):
ls -A ~/.Trash 2>/dev/null | wc -l  # report entry count; inspect/empty in Finder

# Linux home breakdown
dust -x -d 1 -n 25 -X .herdr -X git ~
dust -x -d 2 -n 25 ~/.cache ~/.local/share ~/.local/state /tmp
```

### Visualizations (`duckdb` + `uplot bar -o -M`)

Always pair `duckdb -markdown` accounting tables with inline `uplot bar -o -M`
charts (never hand-drawn ASCII bars). On large multi-surface audits, you may
also publish an interactive HTML breakdown via `toolkit artifacts publish`:

```bash
# Phase 1: storage breakdown bar chart
duckdb -csv -noheader -c "
  SELECT bucket, ROUND(nominal_gib, 1)
  FROM read_json_auto('buckets.json')
  ORDER BY nominal_gib DESC;
" | uplot bar -d , -t "Storage Breakdown (Nominal GiB)" -o -M

# Phase 4: real physical space reclaimed per batch (GiB)
duckdb -csv -noheader -c "
  WITH s AS (
    SELECT row_number() OVER () AS seq, label, df_avail_kib / 1048576.0 AS gib
    FROM read_json_auto('disk_snapshots.json')
  )
  SELECT replace(label, 'after_', 'Batch '), ROUND(gib - LAG(gib) OVER (ORDER BY seq), 2)
  FROM s QUALIFY seq > 1 ORDER BY seq;
" | uplot bar -d , -t "Physical Space Reclaimed by Batch (GiB)" -o -M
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

1. **Herdr UI spaces (local + remote clients):**

   Do **not** pass `--on mac-current` on `macbook` (`hc exec --on mac-current`
   fails with `unknown machine "mac-current"`). Note `herdr-app ls` semantics:
   local spaces on the queried UI report `machine: null`, while remote spaces
   report `machine: "<host>"`. Run `herdr-app ls` locally on `macbook`
   (matching `machine == null || machine == "macbook"`) and query remote UI
   clients (`desktop`) for the target host (`machine == "<host>"`):

   ```bash
   # When running on macbook:
   herdr-app ls
   hc exec --on desktop --timeout 12 -- herdr-app ls
   # On headless hosts (karpathy, jobs), query remote UI clients managing them.
   ```

   Protect every open space `folder` and every pane's terminal address
   (including idle/errored panes).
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
   - **Isolate stderr on `toolkit --json` commands:** `toolkit` prints
     version-lag warnings to stderr, so never merge `2>&1` into a JSON file
     (use `2>/dev/null` or a separate `.err` file).
   - Query active agents first to avoid hitting the 200-item pagination limit
     on historical ended/stale records:
     `toolkit agent ls --active --machine <host> --limit 200 --json 2>/dev/null`
     (fall back to per-harness `--harness <claude-code|codex|antigravity>` only
     if `--active` sets `nextCursor`). Walk `parentKey` -> `key` edges from any
     live terminal/pane or direct CWD, plus any unended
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

   - Active Tend leases & cross-check: `toolkit tend lease list --json 2>/dev/null`
     and `toolkit tend worktrees --worktree-min-age 0s --verbose --json 2>/dev/null`.
     Always **union** `tend` holds with your own live graph (`tend` catches
     Forum metadata paths while occasionally missing an active Herdr UI space;
     protect paths outside an approved sweep with temporary `toolkit tend lease`
     entries and release them afterward).
   - Open Forum notices: `toolkit forum list --limit 100 --json 2>/dev/null` —
     extract paths from both `title`/`body` text **and**
     `creator`/`owner`/`lastReplyAuthor.metadata.{worktree,cwd}` on open
     `kind == "notice"` threads (e.g. `FM-671` held `brim-hybrid-identity` via
     `creator.metadata.worktree` without naming the path in its body).
   - Git-locked worktrees (`locked` attribute in `git worktree list --porcelain -z`).
   - **Depth-2 standalone clone sprawl:** Scan depth 2 under `~/.local/state`,
     `~/.cache`, and `~/.toolkit` for `.git` directories/files (e.g.
     `~/.local/state/<run>/checkout`, `~/.cache/<dir>/source`,
     `~/.toolkit/<dir>/repo`).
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

### Clean Unmerged & Stale-`REBASE_HEAD` Worktrees

- **Named branch:** Verify
  `git -C ~/git/monorepo rev-parse --verify "refs/heads/$BR"`, stop fsmonitor,
  then `git worktree remove -- "$WT"`. Git keeps the branch and all commits.
- **Detached HEAD not on `origin/main`:**
  `git -C ~/git/monorepo update-ref "refs/rescue/cleanup-$(date +%Y%m%d)/wt-$SLUG" "$HEAD_SHA"`
  and verify before `git worktree remove`.
- **Stale `REBASE_HEAD` on an otherwise clean worktree:** A detached worktree
  whose `HEAD` is in `origin/main` can still hold an unmerged commit in
  `$(git -C "$WT" rev-parse --git-dir)/REBASE_HEAD`. Check and rescue it before
  removal:

  ```bash
  GD="$(git --no-optional-locks -C "$WT" rev-parse --git-dir)"
  if [ -f "$GD/REBASE_HEAD" ]; then
    RH="$(cat "$GD/REBASE_HEAD")"
    if ! git -C ~/git/monorepo merge-base --is-ancestor "$RH" origin/main 2>/dev/null; then
      REF="refs/rescue/cleanup-$(date +%Y%m%d)/wt-${SLUG}-rebase-head"
      git -C ~/git/monorepo update-ref "$REF" "$RH"
      test "$(git -C ~/git/monorepo rev-parse --verify "$REF")" = "$RH"
    fi
  fi
  ```

### Standalone Clone (`~/.cache`, `~/.local/state`, `~/.toolkit`, `/private/tmp`, `$TMPDIR`)

`git fetch <local_clone> <raw_sha>:<ref>` fails on dangling `commit-tree` SHAs.
Point a temporary ref in the clone at `$SAVE_SHA` first, then fetch that ref:

```bash
git -C "$CLONE" update-ref refs/rescue-export/tmp "$SAVE_SHA"
REF="refs/rescue/cleanup-$(date +%Y%m%d)/sa-$SLUG"
git -C ~/git/monorepo fetch --no-tags "$CLONE" "refs/rescue-export/tmp:$REF"
test "$(git -C ~/git/monorepo rev-parse --verify "$REF")" = "$SAVE_SHA"
git -C "$CLONE" fsmonitor--daemon stop
```

- **Nested worktree & linked/shared-clone ordering:**
  - Never remove a clean parent feature worktree (e.g.
    `renovate-dependency-plan`) until all nested `.claude/worktrees/*` children
    inside it have been classified, rescued, and removed first.
  - Before deleting any standalone clone, inspect `.git` files and
    `.git/objects/info/alternates` across all candidate clones
    (`[ -f "$c/.git" ] && cat "$c/.git"; cat "$c/.git/objects/info/alternates" 2>/dev/null`).
    A candidate like `renovate-root-admission/source/.git` may be a linked
    worktree or `--shared` clone pointing into a sibling clone; rescue and
    remove dependent child/shared clones **before** deleting their parent or
    alternate source clone.
- **Broken gitfile / missing alternate fallback:** If a `--shared` clone or
  linked worktree fails `read-tree`, `status`, or `fetch` because its sibling
  alternate source was already removed:
  - Set `GIT_ALTERNATE_OBJECT_DIRECTORIES=~/git/monorepo/.git/objects` to run
    `git status` / `git diff HEAD` on missing-alternate `--shared` clones so
    you can inspect and rescue or back up modified files cleanly.
  - When a linked worktree's `.git` gitfile target is gone but its exact base
    `HEAD` exists in `~/git/monorepo`, reconstruct a verified lossless rescue
    commit directly with `GIT_DIR=~/git/monorepo/.git GIT_WORK_TREE="$CLONE"
    GIT_INDEX_FILE="$IDX"` (`read-tree <HEAD>`, `add -A`, verify
    `diff --cached --name-status <HEAD>` matches the expected dirty files,
    `write-tree`, `commit-tree`) and also back up modified files to
    `~/.local/state/disk-cleanup-patches/<slug>/`.
  - Otherwise, skip automatic deletion during the bulk pass; on explicit
    follow-up approval, copy modified files into
    `~/.local/state/disk-cleanup-patches/<slug>/` before removing the
    directory.
- **Preserve sibling evidence files:** When a parent scratch folder holds small
  `.patch`, `.log`, `.bundle`, or `.json` artifacts alongside a large git clone
  (`source/`, `checkout/`, `repo/`), delete only the verified clone
  subdirectory (or archive the small siblings under
  `~/.local/state/worktree-cleanup/<run-id>/`) so evidence is never discarded.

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
| Xcode DerivedData & retired Simulators | `dust -d 2 ~/Library/Developer` and `xcrun simctl list devices -j` (strip any non-JSON CoreSimulator upgrade banner lines before the first `{`; if `CommandLineTools` is selected and `xcrun simctl` fails, inspect `~/Library/Developer/CoreSimulator/Devices/*/device.plist` via `plutil -p` for `name`, `runtime`, `state`, and `lastUsedAt`) | `DerivedData` and `xcrun simctl delete unavailable` are rebuildable; also audit per-UDID `du -sh ~/Library/Developer/CoreSimulator/Devices/*` for retired project test devices (e.g. old `Facet Live Sync` simulators still marked "available" holding 30+ GiB of file-private APFS blocks), verify `Shutdown` + idle, and remove by exact UDID while keeping standard devices and iOS runtimes |
| Orphaned Chrome / Canary code-signing clones | `dust -d 2 ~/Library/Caches` / `CodeSignClone` | APFS-shared copies can show 80+ GiB nominal in `dust` with smaller per-file private allocation; check Chrome/Canary processes and `lsof` before removing orphaned signing copies, preserving browser profiles and `.app` bundles |
| Idle temp media fixtures & nested e2e clones | `dust -d 1 "${TMPDIR%/}"` (`media-file-activity-*`) and worktree `.turbo`/e2e scratch dirs | Fast zero-risk headroom after confirming no open file handles via `lsof` |
| macOS Aerial Wallpapers | `~/Library/Application Support/com.apple.wallpaper/Store/Index.plist` | Check whether `Shuffle All Aerials` is enabled before flagging ~20 GiB of aerial videos as unused bloat |
| Retained inactive worktrees (APFS dedup) | `toolkit tend` APFS dedup preview | Deduplicate shared blocks on worktrees that must stay on disk |
| Homebrew old kegs & downloads | `brew cleanup -n` and `brew cleanup -s -n` (`ls -lhS ~/Library/Caches/Homebrew/downloads`) | Keep warm caches unless low; `brew cleanup --prune=14` removes old versions only, while `brew cleanup -s` drops already-installed `.dmg`/`.zip` downloads (also inspect `/opt/homebrew/Caskroom/*` for multi-GiB casks such as `mactex-no-gui`) |
| Finished Antigravity scratch dirs | `dust -d 1 -n 15 ~/.gemini/antigravity-cli/brain` and `du -sh ~/.gemini/antigravity-cli/brain/*/scratch` | Check `transcript.jsonl` mtime; large `>48h` `scratch/` subdirs can be trimmed while keeping transcripts and artifacts intact (ask before removing non-trivial outputs) |
| Idle `toolkit browser` profiles | `du -sh ~/.toolkit/browser/profiles/*` and `ps aux \| grep -- --user-data-dir=` | A profile can hold signed-in accounts, so ask before removing any; **always keep** one that `ps` shows in `--user-data-dir=` |
| Duplicate `ffmpeg-static-nodejs` & old `codex-cask` archives | `du -sh ~/Library/Caches/ffmpeg-static-nodejs ~/.local/state/codex-cask/*` | `ffmpeg-static-nodejs` accumulates duplicate ~18 MiB downloads (3–10+ GiB); `~/.local/state/codex-cask/<old-version>` holds superseded cask installs |
| Toolkit scratch (`projection-*`, `mc/{instances,qa-*,export,probe}`) | `du -sh ~/.toolkit/projection-* ~/.toolkit/mc/*` | Offer idle `projection-*` and `mc/{instances,qa-*,export,probe}` after confirming no live server; keep `~/.toolkit/mc/cache` and Forum-held `suite-rehearsals` (e.g. `FM-250`) |

### Deep-Dive Opt-In Surfaces (Toolchains, Uninstalled Editors, Games, `.git` Packs)

When the user asks to dig beyond worktrees and caches, inspect these high-yield
opt-in surfaces (never delete without explicit approval):

| Surface | Inspection | Safe Handling & Guardrails |
| --- | --- | --- |
| Old `mise` tool versions | `mise prune --dry-run 2>&1` *(note: `mise prune` prints removable paths to stderr, not stdout)* | Often reclaims 5–10+ GiB of superseded versions across `node`, `java`, `go`, `python`, `awscli`, `argocd`, etc. |
| Old `rustup` toolchains | `rustup toolchain list -v` and `du -sh ~/.rustup/toolchains/*` | Keep active/default toolchain (and pinned nightly if needed); offer superseded versions via `rustup toolchain uninstall` |
| Old Terraform/OpenTofu providers, Gradle caches & Playwright browsers | `du -sh ~/.terraform.d/plugin-cache/*/*/* ~/.gradle/caches/* ~/Library/Caches/ms-playwright/*` | Offer older duplicate provider binaries (e.g. multiple ~750 MiB `hashicorp/aws` releases), superseded Gradle version caches, and older Playwright browser revisions |
| Uninstalled editor & retired harness remnants | Cross-check `/Applications` against `~/.cursor`, `~/.local/share/cursor-agent`, `~/Library/Application Support/{Cursor,Zed,Code}`, `~/Library/Caches/com.todesktop.230313mzl4w4u92.ShipIt` (Cursor updater), `~/.kimi-code`, `~/.vscode`, and `~/git/monorepo/.git/cursor` | High-confidence opt-in reclaim when the `.app` bundle is no longer installed in `/Applications` |
| Monorepo `.git` packs | `git -C ~/git/monorepo count-objects -vH` and `ls -lhS ~/git/monorepo/.git/objects/pack` | Note loose-object/multi-pack bloat and `.git/cursor/*` shadow repos; use `git maintenance run --task=gc` or `git gc` only when no concurrent Git writes are active |
| Idle games & never-opened apps | Parse Steam `~/Library/Application Support/Steam/steamapps/appmanifest_*.acf` (`LastPlayed`, `SizeOnDisk`) and Spotlight `mdls -raw -name kMDItemLastUsedDate /Applications/*.app` | Always cross-check repo history and `sandbox/` (`git log --all --grep=<name>`) before deleting game-adjacent assets (e.g. `sandbox/poc/scythe`). Check `pgrep syncthing` before touching `~/Sync/` so local deletes do not propagate to other machines. Flag `root:wheel`-owned apps (e.g. `/Applications/OneDrive.app`) for interactive `sudo` or Finder Trash |

## 6. Verification & Closeout Checklist

- Record `df -h /System/Volumes/Data` and `diskutil apfs list` (or `df -h /`)
  before and after each phase.
- Confirm all open Herdr spaces on local `macbook` and `desktop` still exist on
  disk (`missing=[]`).
- Verify every removed worktree's pre-recorded named branch SHA still matches
  (`git -C ~/git/monorepo rev-parse --verify "refs/heads/$BR"`). If a
  concurrent agent's `git-spice repo sync` pruned merged local branches
  mid-sweep while the commit objects remain in `.git/objects`
  (`git cat-file -t <SHA>`), restore them with `git update-ref` and re-verify.
- Confirm rescue refs exist
  (`git -C ~/git/monorepo for-each-ref refs/rescue/cleanup-YYYYMMDD/ | wc -l`).
- Confirm preserved Docker volumes (`docker --context orbstack volume ls`) and
  untouched opt-in caches (`~/.tart`, `~/.gradle`, etc.) remain intact.
- Resolve the scoped Tracker Forum thread with `--expected-revision <N>`.
- Present final before/after tables using `duckdb -markdown` **and** inline
  `uplot bar -o -M` charts (free-space progression and GiB reclaimed per
  batch).
