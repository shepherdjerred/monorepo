export const TEND_HELP = `
toolkit tend — inspect and reap orphaned local dev resources (dry-run by default)

Usage:
  toolkit tend status [--json] [--worktree-min-age 3d] [--offline]
  toolkit tend run [--apply] [--only <surfaces>] [--worktree-min-age 3d] [--immediate-proxies] [--lock-wait 0s] [--offline] [--json]
  toolkit tend worktrees [--apply] [--worktree-min-age 3d] [--git-dir <dir>] [--include-closed-prs] [--lock-wait 0s] [--summary] [--verbose] [--json]
  toolkit tend dedupe [--apply] [--worktree <path>] [--dedupe-min-size 64k] [--no-refresh] [--lock-wait 0s] [--git-dir <dir>] [--summary] [--json]
  toolkit tend schedule install | uninstall | status [--json]
  toolkit tend retired-tools [--json]
  toolkit tend lease list [--json]
  toolkit tend lease acquire --kind <kind> --target <target> [--ttl 4h] [--worktree <path>] [--id <id>] [--json]
  toolkit tend lease release <id> [--json]
  toolkit tend lease wrap --kind <kind> --target <target> [--ttl 4h] -- <command...>

Surfaces (--only comma-separated):
  worktrees, dedupe, postgres, processes, tailscale-serve, docker, artifacts, leases

Notes:
  - Runs are read-only / dry-run unless --apply is passed. Only one applied
    run works at a time: a second one fails at once, or with --lock-wait
    <duration> waits that long for the first to finish. Dry runs never wait.
  - A worktree is removed only when nothing holds it (live Herdr terminal,
    process, lease, Forum notice, pool or live-agent lock), it has no open
    pull request, and it has been idle for 3d (72h) by default. Uncommitted
    work, and detached commits that are not on the default branch, are saved
    under refs/tend/rescue/ first; unmerged branches are kept.
  - --summary prints the per-reason keep counts without the item lists;
    --verbose also lists every kept worktree with its reason.
  - dedupe replaces tracked files that are identical across a repository's
    worktrees with APFS copy-on-write clones of one copy (macOS only). Nothing
    is deleted. Files under --dedupe-min-size (default 64k), modified or
    untracked files, and worktrees mid git operation are left alone;
    --worktree limits replacement to one worktree. The index is refreshed
    afterwards only in worktrees nobody is using; --no-refresh skips it
    everywhere. "tend status" does not plan dedupe unless --only names it.
  - "schedule install" loads a macOS LaunchAgent that runs
    "tend run --apply --only worktrees,dedupe" daily at 04:30 local time (or at the
    next wake after it). Installing removes nothing. To sweep by hand, read
    "tend worktrees" (dry run), then run "tend worktrees --apply".
  - Open Forum notices scoped to host/<thisHost> protect referenced paths, and
    notices with "databases" or "testing" hold postgres + processes sweeps.
  - Tailscale Serve port 443 and root "/" are unconditionally immune.
`.trim();
