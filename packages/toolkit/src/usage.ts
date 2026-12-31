export function printUsage(): void {
  console.log(`
toolkit - the monorepo command hub

Usage:
  toolkit <command> [arguments...]

Platform commands (native CLI passthroughs):
  gh          GitHub CLI (GH_REPO=shepherdjerred/monorepo)
  woodpecker  Woodpecker CI CLI
  git-spice   Stacked branch and PR workflow (alias: spice)
  grafana     GCX (homelab Grafana, brokered token)
  prom        GCX metrics (homelab Grafana)
  loki        GCX logs (homelab Grafana)
  tempo       GCX traces (homelab Grafana)
  temporal    Temporal CLI (--profile homelab)
  argocd      Argo CD CLI (homelab server, --grpc-web)
  cf          Cloudflare CLI
  tailscale   Tailscale CLI
  talosctl    Talos CLI (homelab os:admin talosconfig over a pipe)
  turbo       Turborepo CLI (homelab ci-cache read-only remote cache via Keychain/DPAPI)

Credential helpers (no secrets on disk):
  kube credential              kubectl exec plugin for the homelab admin user
  aws credential <PROFILE>     AWS credential_process for S3-compatible profiles
  run --env NAME[,NAME] -- CMD Run CMD with the named credentials in its env
  credentials flush [NAME...]  Drop cached 1Password reads after a rotation
  credentials references --json Show effective op:// locators without values

Monorepo workflows:
  tracker <COMMAND>           First-party issues, comments, votes and actor identity
  support <COMMAND>           Product support cases, triage, and reply drafts
  experiments <COMMAND>       Plan, run, and review experiments in Hub
  forum <COMMAND>             Agent notices, discussions, and replies
  artifacts <COMMAND>         Publish for review, manage workbooks, wait for comments, reply
  browser <COMMAND>           First-party browser automation daemon (session, open, snap, click, screenshot, doctor)
  incident <COMMAND>          Shared-system incidents: check, wait, take, declare, resolve
  security <COMMAND>          Hub security attack surface: summary, projects, points, findings, stale
  agent <COMMAND>             Central Agent Registry (whoami, ls, discover, show, transcript, plan, ownership, orphans, reach, send, link, daemon)
  ci wait [PR]                Block until merge readiness or an actionable blocker
  ci wait --main              Block until main's own verifying run passes or fails
  ci explain|main|load        Failure evidence, main health, and CI capacity
  merge <COMMAND>             Submit, inspect, prioritize, wait for, retry or cancel a Hub merge
  pr health [PR_NUMBER]        Check merge, exact-head Woodpecker CI, and review
  pr land [PR]                 Wait for exact-head readiness, then squash-merge
  pr asset [PR] <FILE|DIR...>  Upload review media to public.sjer.red
  share <public|private> <PATH...> Share files by URL (private = tailnet-only; public = world-readable)
  monarch <status|ls|download|cat> Download and inspect daily Monarch exports from SeaweedFS
  finance <summary|accounts|transactions|cashflow|account|auth|status|hints|import-docs|import-monarch> Read Finance; account corrections, source status, model hints, finance auth, and document and Monarch CSV import
  ha <COMMAND>                Inspect and control Home Assistant (status, states, services, call, history, logbook, template, automations)
  storm-forum <COMMAND>       Read and post to The Storm's XenForo forum (nodes, threads, read, post, reply, edit)
  pr review <ACTION> <PR>      Inspect or resolve review-provider findings
  pr orphans|claim|unclaim|handoff Audit, claim, release, or hand off PR ownership
  deployed [SELECTOR]          Trace a commit or service to the live homelab
  deploy <COMMAND>            Select, promote, approve, and inspect releases
  service <new|activate>      Scaffold a Hub module or hosted service, or activate a prepared one
  screenshot <PKG> [ROUTE]     Start a site and capture a browser screenshot
  screenshot-server <PKG>      Start a site without browser credentials
  alerts <list|show>           Query the durable alert ledger
  mail <list|show|retry|cancel> Inspect, retry, or cancel Mail outbox messages
  golink <list|get|upsert|delete> Manage first-party go/ short links
  charts <list|show|summary|yank|unyank> Inspect and manage first-party Helm charts
  ci-cache <summary|namespaces|entries|purge> Inspect and purge CI build cache namespaces
  test-engine <summary|runs|show|flaky|slow> Inspect CI test runs, flaky tests, and slow tests
  reports <list|show|schedules|digests> Inspect Hub recurring reports, runs, schedules, and digests
  ops summary [--needs-me]     Summarize the homelab ops snapshot
  scout ops <ACTION>           Operate Scout's durable pipeline without a browser
  promotion <ACTION> [TARGET]  Operate The Storm promotion agents and posting history
  errors <SUBCOMMAND>          Query and triage first-party error tracking
  analytics <SUBCOMMAND>       Query first-party analytics, dashboards, friction, and SQL
  flags <COMMAND>              Read and apply deployment flag documents
  discord <SUBCOMMAND>         Use the local Discord session daemon
  mc <SUBCOMMAND>              Drive Minecraft sandboxes (WorldEdit, console, snapshots)
  gsc <SUBCOMMAND>             Google Search Console (read-only: sites, query, inspect, sitemaps)
  pinterest <SUBCOMMAND>       Pinterest Ads API v5 (full read/write, $10/day budget guard)
  bing <SUBCOMMAND>            Bing Webmaster Tools and IndexNow URL submission
  edge <SUBCOMMAND>            Cloudflare edge, AI-bot, RUM, DNS, R2, and Speed analytics
  perf <SUBCOMMAND>            PageSpeed Insights, CrUX CWV, CrUX History, and local Lighthouse
  seo <SUBCOMMAND>             Zero-credential SEO, AI-readiness, and sitemap audit
  insights <SUBCOMMAND>        Unified cross-source diagnosis (GSC + Bing + Edge + Analytics + SEO)
  audit <PKG|URL>              Single-boot local site quality battery (axe + Lighthouse + SEO + health)
  check <SUBCOMMAND>           Run repository conformance gates (conventions)
  tend <SUBCOMMAND>            Inspect and reap orphaned local dev resources
  expose <http|tcp> <PORT>     Expose a local port on Tailscale Serve with a lease
  llm proxy <ACTION>           Configure workstation LLM gateway proxy and CA trust

Global options:
  --version                    Print toolkit version
  --help, -h                   Print this help

Passthrough behavior:
  Arguments after a platform command are passed to the native CLI unchanged.
  Explicit flags and environment values override the defaults shown above.

Examples:
  toolkit gh pr view
  toolkit woodpecker pipeline ls shepherdjerred/monorepo
  toolkit prom query 'up == 0'
  toolkit loki query '{namespace="temporal"}'
  toolkit incident check --system main-ci
  toolkit incident wait --system delivery
  toolkit pr health
  toolkit deployed scout/prod
  toolkit ops summary --needs-me
  toolkit gsc query --site sjer.red --since 28d --limit 10
  toolkit edge bots --zone sjer.red --host sjer.red --paths
  toolkit insights report sjer.red
  toolkit tend status
`);
}
