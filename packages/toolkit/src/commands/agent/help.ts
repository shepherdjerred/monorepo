export const AGENT_HELP = `toolkit agent <COMMAND> [ARGS...] [OPTIONS]

Central Agent Registry CLI: inspect identity, discover active & historical
agents, read archived transcripts/plans, manage links, reach/message agents
via Herdr, dispatch queued agent work, run the host agent daemon, and handle
harness identity hooks.

Commands:
  whoami [--json]                        Show detected agent identity, Herdr & git context
  ls [--active] [--machine M] [--harness H] [--limit N] [--json]
                                         List agents from packages/agents
  discover <QUERY> [--active] [--limit N] [--json]
                                         Search agents, transcripts, plans, worktrees & links
  show <TARGET> [--transcript] [--plans] [--json]
                                         Resolve target and render full agent profile card
  inspect <TARGET> [--json]              Resolve target, ownership, and live local usage
  priority <list|get|set|clear> [ARGS] [--json]
                                         Read or update Herdr terminal priorities in packages/agents
  dispatch <ISSUE-ID> [--provider auto|claude-code|codex|antigravity|grok|muse]
           [--worker M] [--lock L] [--note TEXT] [--json]
                                         Queue an issue for autonomous agent dispatch
  queue [--json]                         Show dispatch workers and active/queued assignments
  cancel <ISSUE-OR-ASSIGNMENT-ID> [--reason TEXT] [--json]
                                         Cancel an active or queued dispatch assignment
  transcript <TARGET> [--tail N] [--json]
                                         Fetch session transcript turns
  usage [LOCAL_TERMINAL...] [--json]      Read per-session usage for live Herdr terminals on this host
  plan <TARGET> [--json]                 Fetch preserved plan markdown
  ownership <KEY> [--json]               Show root, children, worktrees, and links
  orphans --kind worktree|pr [--limit N] [--json]
                                         List worktrees or PR links with no live root
  reach <TARGET> [--to KEY|ADDR] [--json]
                                         Resolve target (packages/agents, fallback Tracker) & probe hc
  send <TARGET> <MESSAGE> [OPTIONS]      Deliver via hc send (issue/forum fallback preserved)
  link add <KIND> <REF> [--role R] [--title T] [--url U] [--plan PATH] [--json]
                                         Register a link (and optional local plan for sync)
  link ls [TARGET] [--json]              List links for current or target agent
  daemon install|uninstall|status|run [--once] [--interval-sec 20] [--json]
                                         Manage the com.jerred.agent-reporter host daemon
  identity-hook <claude-code|codex> [--event start|end] [--local-only]
                                         Native harness identity hook (JSON on stdin)
  resume-report --pid PID --name WRAPPER [-- AGENT_ARGS... | --windows-wrapper]
                                         Keep hc's OSC 7577 resume record current for a running
                                         agent (Windows wrapper supplies JSON argv on stdin)
  backfill [--dry-run] [--limit N] [--json]
                                         Backfill Tracker, Incidents & Artifacts into packages/agents

Targets:
  AI-123 | FM-45 | INC-12 | PR#450 | owner/repo#450
  claude-code:<session> | karpathy/t5d | /path/to/worktree

Common options:
  --json                 Compact JSON output
  --agents-url URL       Override AGENTS_API_URL (default https://agents.tailnet-1a49.ts.net)
  --url URL              Override Tracker URL (reach/send/backfill)
  --actor-key KEY --actor-kind KIND --actor-name NAME
`;
