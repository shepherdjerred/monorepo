# Windows, WSL2, and Docker Desktop Cleanup Reference

Platform-specific procedures and pitfalls for `desktop` (Windows 11 + WSL2 +
Docker Desktop).

## Batched `dust` Scans on `C:`

Run non-overlapping batches rather than scanning `C:\` in one pass:

```powershell
# 1. C: root excluding Users and Windows
dust -d 1 -n 30 -X Users -X Windows C:\

# 2. User profile excluding AppData, .herdr, and Git
dust -d 1 -n 30 -X AppData -X .herdr -X Git C:\Users\Jerred

# 3. AppData separately
dust -d 2 -n 30 C:\Users\Jerred\AppData\Local
dust -d 1 -n 15 C:\Users\Jerred\AppData\Roaming

# 4. Windows Temp and .herdr worktrees separately
dust -d 1 -n 30 C:\Users\Jerred\AppData\Local\Temp
# Note: `dust -X .claude C:\Users\Jerred\Git` still descends into
# `monorepo\.claude\worktrees` because `-X` matches relative to the root arg.
# Scan `monorepo` directly with `-X .claude` and sibling `Git\*` repos separately:
dust -d 1 -n 30 -X .claude C:\Users\Jerred\Git\monorepo
dust -d 1 -n 20 -X monorepo C:\Users\Jerred\Git

# Account for protected Syncthing service data on C:\Users:
dust -d 1 -n 15 C:\Users\SyncthingServiceAcct
```

- **Fast NTFS worktree sizing (`robocopy` vs. `dust`):** Running `dust` across
  20–80 Bun worktrees on NTFS stalls 5–10+ minutes on per-file hardlink
  resolution. Size individual worktrees in ~1.3 s using multi-threaded dry-run
  `robocopy` (subtracting `node_modules` estimates physical non-hardlinked
  bytes):

  ```powershell
  robocopy <worktree-dir> C:\__nonexistent__ /L /S /NFL /NDL /NJH /BYTES /MT:16 /XJ
  ```

- **Windows CLI nuances:**
  - `herdr-app ls` has no `--ui` flag on Windows (it lists all spaces directly).
  - `duckdb` may require `mise x duckdb -- duckdb` (e.g. `mise x duckdb@2.0.1 -- duckdb`) when no global shim is active.
  - `uplot` is not installed natively on Windows; `duckdb -markdown` tables are
    the required baseline on Windows (use `uplot` inside WSL only if desired).

Always check free space with:

```powershell
[math]::Round([IO.DriveInfo]::new('C').TotalFreeSpace / 1GB, 2)
```

## Windows Worktree & Clone Removal Pitfalls

- **Speeding up `git worktree remove` without `--force`:** Windows `git.exe`
  uses MSYS2 `unlink()`, which takes 5–10+ minutes per worktree containing
  `node_modules`. After verifying the worktree is unprotected and
  `git status --porcelain` is empty, delete `.gitignore`d `node_modules` and
  `.turbo` first with native Win32 `cmd /c rmdir /s /q <path>`, then run
  non-forced `git -C C:\Users\Jerred\Git\monorepo worktree remove <worktree>`.
  Parallelize up to 4 disjoint worktrees at a time; never let two workers touch
  the same list.
- **Read-only `.git/objects/pack/*` files:** Python `shutil.rmtree` fails with
  `PermissionError: [WinError 5]` on Git packfiles. Clear `stat.S_IWRITE` in an
  `onexc` callback before retrying `func(path)`.
- **WSL-created clones in `Temp`:** Clones checked out from WSL often report
  `dirty=4` or `dirty=5` solely for WSL symlinks (`.claude/skills`,
  `packages/storm-stats/public/storm`, `packages/ts-mc-docs/public/storm`,
  `sandbox/archive/clauderon/mobile/src/types/generated/index.ts`,
  `sandbox/practice/fastbook/clean/images`). Verify every dirty line is one of
  those symlink paths and confirm the PR is `MERGED` before deleting.
- **Deleted-working-tree clones (`*-test-source`, `errors-console-delivery-*`):**
  Partial/torn-down clones can report 48k–52k `D` lines in `git status` with
  zero non-`D` modifications; confirm `0` non-`D` changes and PR `MERGED` (or
  `HEAD` in `origin/main`) before removing.
- **Ownership script pitfalls:**
  - Always exclude your own `$PID` when scanning `Win32_Process.CommandLine`.
  - PowerShell 5.1 lacks the `??` and `? :` operators; run scripts that use them
    with `pwsh` (PowerShell 7+).
  - If a WSL process has CWD `/mnt/c/Users/Jerred`, do **not** let
    `C:\Users\Jerred` prefix-match every worktree below `C:\Users\Jerred`.
  - Filter out Central Agent Registry `status == "stale"` records and
    `hc ls --all` terminals with `state == "finished"` (even when `keep: true`)
    so retired kept terminals do not falsely protect abandoned worktrees.
  - Verify `git remote get-url origin` on standalone repos before assuming a
    numeric folder name is a monorepo PR (e.g. `~/Git/6035-workspace` is
    `sj-omscs/6035-workspace`, not PR `#6035`).

## Common High-Yield Windows Targets

| Location | What to check | Safe handling |
| --- | --- | --- |
| `C:\e2e*-probe-*`, `C:\w<PR>-*` | Finished Linux E2E probe checkouts, native PR test sandboxes, + `.turbo\e2e-affected-linux\clone-*` | Confirm PR merged + no live process, then remove |
| `C:\Users\Jerred\fm948-*`, `C:\tmp` | Home-root verification clones and OpenTofu validation scratch dirs | Verify merged/clean (or rescue if dirty) and no `*.tfstate*` before removing |
| `%TEMP%\errors-*`, `*-restack-*`, `*-test-source`, `errors-console-delivery-*`, `*.bundle` | Agent scratch clones, deleted-working-tree clones, worktrees, and recovery bundles | Verify PR `MERGED` via `gh pr view` and symlink-only or `D`-only status |
| `C:\Users\Jerred\.gemini\antigravity-cli\worktrees\<conv-id>\*` | Orphaned Antigravity subagent worktrees | Check parent `transcript.jsonl` age (`>=24h`) and live owners before removing |
| `%TEMP%\wsl-crashes\*.dmp` | Old WSL crash dumps | Safe to delete `.dmp` files |
| `AppData\Roaming\Blitz\flutter\dumps\*.dmp` | Old Blitz crash dumps (often 5+ GiB) | Delete `.dmp`; keep adjacent `.txt` reports |
| `C:\Users\Jerred\.gemini\antigravity-cli\brain\*\scratch` | Old finished conversation scratch dirs | Check parent `transcript.jsonl` timestamp; ask before deleting large outputs |
| `C:\Users\Jerred\VirtualBox VMs` | Leftover VM `.sav` snapshots after VirtualBox purge | Remove authorized VM dirs; app uninstall requires elevated Admin |
| `C:\Users\SyncthingServiceAcct`, `AppData\Local\darner`, `LarpCity\cache`, `~/Git/larp` | Protected synced data and active `larp` dependencies | **Always hold** (`darner` is referenced by `~/Git/larp`); by contrast, retired Victory dirs (`jerred-victory-lab`, `VIctory-NVIDIA`) are opt-in |

## WSL2 (`Ubuntu-24.04`) Audit & Compaction

1. **Always pass `-x` (`--one-file-system`) to `du`** inside WSL so it never
   traverses `/mnt/c`:

   ```bash
   wsl -d Ubuntu-24.04 -- bash -c "df -h /; du -xh --max-depth=2 /home/jerred /tmp | sort -hr | head -n 40"
   ```

2. **Check live processes and CWDs** before removing files or shutting down WSL:

   ```bash
   wsl -d Ubuntu-24.04 -- ps -eo pid,user,etime,args --sort=-etime | head -n 25
   wsl -d Ubuntu-24.04 -u root -- sh -c 'for p in /proc/[0-9]*/cwd; do [ -e "$p" ] && readlink "$p"; done | sort -u'
   ```

3. **Clean inside Ubuntu**, preserving warm toolchains (`.bun`, `.rustup`,
   `.local/share/mise`, `.gradle`, `.nuget`, `.terraform.d`, `~/git/monorepo`)
   unless the user asks for a full wipe.
4. **Trim and compact `ext4.vhdx` back to Windows `C:` (no Admin needed on WSL 3.0+):**

   ```powershell
   wsl -d Ubuntu-24.04 -u root -- bash -c "fstrim -v /; sync"
   wsl --shutdown
   # --compact fails with ERROR_VIRTUAL_DISK_LIMITATION if the VHDX is sparse:
   wsl --manage Ubuntu-24.04 --set-sparse false
   wsl --manage Ubuntu-24.04 --compact
   ```

5. **Verify** `ext4.vhdx` shrank and Ubuntu boots cleanly:

   ```powershell
   Get-Item "$env:LOCALAPPDATA\Packages\CanonicalGroupLimited.Ubuntu24.04LTS_79rhkp1fndgsc\LocalState\ext4.vhdx" |
     Select-Object Name,@{N='GiB';E={[math]::Round($_.Length/1GB,2)}},Attributes
   wsl -d Ubuntu-24.04 -- bash -c "whoami; df -h /"
   ```

## Docker Desktop Recovery & Wipe

- Check `docker system df` and WSL kernel logs (`wsl -d Ubuntu-24.04 -- dmesg | grep -iE 'sde|i/o error|docker'`).
- If `docker_data.vhdx` is logging `I/O error, dev sde` and hanging Docker CLI
  commands, **ask the user** before wiping (confirm no irreplaceable local
  volumes exist).
- Once authorized to wipe Docker Desktop:
  - Note: `wsl --terminate docker-desktop` alone will **not** unlock
    `docker_data.vhdx` while another WSL2 distro keeps `vmmemWSL` running. You
    must run `wsl --shutdown`.

  ```powershell
  Get-Process -Name 'Docker Desktop','com.docker.backend','com.docker.build','docker-agent','docker' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue
  wsl --shutdown
  Start-Sleep -Seconds 5
  wsl --unregister docker-desktop
  Remove-Item -LiteralPath "$env:LOCALAPPDATA\Docker\wsl\disk\docker_data.vhdx" -Force
  ```

  Docker Desktop recreates a clean empty `docker_data.vhdx` automatically the
  next time it launches.
