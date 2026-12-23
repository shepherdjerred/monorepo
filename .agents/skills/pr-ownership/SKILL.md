---
name: pr-ownership
description: Audit open PR ownership across Herdr, detect and triage orphan or autopilot PRs, claim or unclaim parked PRs, hand off PR custody between Herdr agents, and run end-of-day merge sweeps. Use when checking for unowned PRs, taking or transferring PR custody, triaging blocked owners, or verifying zero orphans before closing out.
---

# PR ownership

Every open PR should have one live, non-blocked Herdr owner or an explicit
exemption. This skill covers auditing open PRs, triaging unowned or blocked
work, and transferring custody without losing branches or interrupting blocked
sessions.

## 1. Inspect first

Run one read-only command to classify every open PR from GitHub first (not only
existing `packages/agents` links):

```bash
toolkit pr orphans [--all-repos] [--include-exempt] [--fail-on-orphan] [--stale-hours <n>] [--json]
```

Hub renders the same live classification at `/agents` (Orphans) and `/merge`
(owner chips). The classifier correlates open GitHub PRs with `packages/agents`
links (`links.byKind`), live Herdr agents (unifying split rows sharing a
`launchId` or live `(herdrCoreId, hcTerminal)`), active worktree branches, and
Hub Merge Queue batches. `toolkit pr orphans` is strictly read-only and never
steals custody.

## 2. Interpret the 5 states

| State             | Meaning                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `orphan`          | No live Herdr owner and not in Hub Merge Queue. Urgent: triage, hand off, close if superseded, or exempt.                                 |
| `queue_autopilot` | Queued in Hub Merge Queue with no live Herdr owner. Dangerous if evicted or failing (`needs-action`), because nobody will repair it.      |
| `owner_blocked`   | Owning Herdr root is `blocked` (e.g. Claude Code usage limit or permission dialog), or `idle` >= 6 h while the PR needs attention.        |
| `active`          | Owned by a live, non-blocked Herdr agent (`claimed` via `packages/agents` PR link, or `inferred` from a live worktree branch).            |
| `exempt`          | Excluded by policy: branch `release-please--branches--*` or GitHub labels `unowned-ok`, `poc`, `wip-poc` (shown with `--include-exempt`). |

## 3. Triage and act by state

- **Superseded orphans:** Verify the PR diff against `origin/main` and active
  open PRs (`gh pr diff <N>`, `git diff`, `gh pr list`) before closing. Close
  with `gh pr close <N> --comment "<why & superseding PR or commit>"` — never
  pass `--delete-branch`, so refs stay recoverable. Comment on any linked
  Tracker issue explaining the closure without marking it `Done` until the
  superseding PR lands.
- **Unowned actionable PRs and `queue_autopilot` PRs:** Pick a live,
  non-blocked Herdr agent with matching domain and context headroom using
  `hc ls`, `toolkit agent usage`, or the candidate suggestions printed by
  `toolkit pr orphans`. Transfer custody with
  `toolkit pr handoff <PR> --to <hc-addr>` — never use `hc send --force` on a
  blocked terminal. Verify `ACK` on the recipient's screen with
  `hc read <addr>` before declaring 0 orphans.
- **Blocked owners (`owner_blocked`):** Inspect the owning terminal with
  `hc read <addr>` to identify why it is blocked (provider usage limit vs
  interactive permission dialog vs stale idle). Ask Jerred before overriding,
  interrupting, or reassigning a blocked agent's PR.
- **Intentional WIPs and POCs:** Apply the GitHub `unowned-ok` (or `poc`) label
  (`toolkit gh pr edit <N> --add-label unowned-ok`) so the PR moves cleanly to
  `exempt` instead of relying on free-text comments.

## 4. Custody commands and automatic capture

```bash
toolkit pr claim <PR...> [--note <text>] [--repo <owner/repo>] [--json]
toolkit pr unclaim <PR...> [--repo <owner/repo>] [--json]
toolkit pr handoff <PR...> --to <hc-addr|agent-key> [--message <text>] [--dry-run] [--json]
```

- **`claim`** registers explicit `owner` custody for parked or stacked PRs not
  yet in Hub Merge Queue, or when adopting an orphan or inferred PR.
- **`unclaim`** marks your session's PR link `released` when stepping away or
  parking a branch without a recipient yet.
- **`handoff`** transfers custody in `packages/agents` to a live, non-blocked
  Herdr agent (`<hc-addr>` or `<agent-key>`) and delivers the handoff prompt
  over `hc send` (`--dry-run` previews without mutating or sending).
- **Automatic ownership capture:** `toolkit git-spice submit`,
  `toolkit pr land`, `toolkit merge submit`, `toolkit merge wait`, and
  `toolkit ci wait` automatically register PR ownership in `packages/agents`
  best-effort when run in an agent session. Read-only commands
  (`toolkit pr health`, `toolkit pr review list`, `toolkit pr orphans`) never
  steal or register custody.

## 5. End-of-day sweep

1. Run `toolkit pr orphans --json` (pass `--all-repos` when auditing beyond the
   monorepo).
2. Clear `queue_autopilot` (`needs-action` first) and actionable `orphan` PRs:
   close verified superseded PRs without deleting branches, or hand off to a
   live agent and confirm `ACK` via `hc read <addr>`.
3. Inspect every `owner_blocked` terminal with `hc read <addr>` and escalate to
   Jerred rather than force-sending.
4. Label intentional long-lived WIPs `unowned-ok` or `poc`, then confirm
   `toolkit pr orphans --fail-on-orphan` exits 0.

Use `monorepo-delivery` for CI waits and merging; full CLI reference lives in
`packages/toolkit/README.md` ("PR ownership and orphan detection").
