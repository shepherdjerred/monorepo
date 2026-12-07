import type {
  FindingSeverity,
  FindingStatus,
  ReproductionStatus,
} from "#shared/contract.ts";

export type SeedFinding = {
  readonly submoduleSlug: string;
  readonly fingerprint: string;
  readonly title: string;
  readonly severity: FindingSeverity;
  readonly category: string;
  readonly cwe: string;
  readonly impact: string;
  readonly description: string;
  readonly reproduction: string;
  readonly reproductionStatus: ReproductionStatus;
  readonly status: FindingStatus;
  readonly trackerIssueKey?: string;
  readonly pointIndexInSubmodule: number;
  readonly scanIndex?: number;
};

export type SeedScan = {
  readonly kind: string;
  readonly title: string;
  readonly commit: string;
  readonly prNumber?: number;
  readonly scope: string;
  readonly summary: string;
  readonly offsetHours: number;
  readonly durationMinutes: number;
  readonly stats: Readonly<Record<string, number>>;
};

export type SeedLearning = {
  readonly submoduleSlug?: string;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
};

export const MONOREPO_FINDINGS: readonly SeedFinding[] = [
  {
    submoduleSlug: "scout-api",
    fingerprint: "scout-api:webhook-sig-bypass",
    title: "Webhook signature verification skips empty body check",
    severity: "critical",
    category: "authentication",
    cwe: "CWE-347",
    impact:
      "Unauthenticated callers can trigger forged Discord webhook events.",
    description:
      "The webhook route short-circuits HMAC validation when `x-signature-ed25519` is missing on empty POST bodies.",
    reproduction: [
      "### Reproduction Steps",
      "1. Start Scout API locally on port `4100`.",
      "2. Send an unsigned empty POST to `/api/webhooks/discord`:",
      "```bash",
      "curl -i -X POST http://127.0.0.1:4100/api/webhooks/discord -H 'content-type: application/json' -d ''",
      "```",
      "3. Observe HTTP `200` instead of `401 Unauthorized`.",
    ].join("\n"),
    reproductionStatus: "ready",
    status: "open",
    trackerIssueKey: "AI-401",
    pointIndexInSubmodule: 1,
    scanIndex: 0,
  },
  {
    submoduleSlug: "homelab-ingress",
    fingerprint: "homelab-ingress:internal-header-trust",
    title:
      "Cloudflare tunnel ingress forwards client-supplied Tailscale headers",
    severity: "high",
    category: "trust-boundary",
    cwe: "CWE-290",
    impact:
      "Spoofed human attribution headers could reach downstream apps if routed via public tunnel.",
    description:
      "Public tunnel ingress routes do not explicitly strip `Tailscale-User-Login` before proxying upstream.",
    reproduction: [
      "### Reproduction",
      "1. Inspect the generated Traefik middleware manifest under `packages/homelab/src/cdk8s`.",
      "2. Send a request through the public route with `-H 'Tailscale-User-Login: jerred@example.com'`.",
      "3. Confirm the upstream debug echo still receives the header.",
    ].join("\n"),
    reproductionStatus: "ready",
    status: "open",
    trackerIssueKey: "AI-402",
    pointIndexInSubmodule: 3,
    scanIndex: 0,
  },
  {
    submoduleSlug: "toolkit",
    fingerprint: "toolkit:exec-arg-injection",
    title: "Git helper passes unescaped ref name into shell command string",
    severity: "high",
    category: "command-injection",
    cwe: "CWE-78",
    impact:
      "Crafted branch names from external PRs could execute arbitrary local shell commands.",
    description:
      "A fallback path interpolates a branch name into `sh -c` instead of passing an argv array to `Bun.spawn`.",
    reproduction: [
      "### Reproduction",
      "1. Run `toolkit pr health` against a branch named `feat/$(id)` in a scratch clone.",
      "2. Observe subshell evaluation in the child command trace.",
    ].join("\n"),
    reproductionStatus: "partial",
    status: "in_progress",
    trackerIssueKey: "AI-403",
    pointIndexInSubmodule: 8,
    scanIndex: 1,
  },
  {
    submoduleSlug: "tasknotes-server",
    fingerprint: "tasknotes:sync-cursor-idor",
    title:
      "Sync delta endpoint omits workspace check when fetching attachment metadata",
    severity: "high",
    category: "authorization",
    cwe: "CWE-639",
    impact:
      "A valid sync token for one vault can read attachment filenames from another vault UUID.",
    description:
      "Attachment lookup queries by `attachmentId` alone without constraining `vaultId` to the authenticated session.",
    reproduction: [
      "### Reproduction",
      "1. Authenticate as Vault A and create an attachment.",
      "2. Query `/api/v1/attachments/<id>` using Vault B bearer credentials.",
      "3. Metadata JSON is returned instead of `404`.",
    ].join("\n"),
    reproductionStatus: "ready",
    status: "open",
    pointIndexInSubmodule: 6,
    scanIndex: 0,
  },
  {
    submoduleSlug: "alert-dashboard",
    fingerprint: "hub:markdown-link-protocol",
    title:
      "Markdown renderer allows non-http protocols in untrusted link targets",
    severity: "medium",
    category: "xss",
    cwe: "CWE-79",
    impact:
      "Malicious markdown annotations could render unsafe `javascript:` links.",
    description:
      "Custom anchor override passes `href` directly without restricting schemes to `http:`, `https:`, and `mailto:`.",
    reproduction: [
      "### Reproduction",
      "1. Create a finding note containing `[click](javascript:alert(1))`.",
      "2. Inspect the rendered `<a>` element href attribute in DevTools.",
    ].join("\n"),
    reproductionStatus: "ready",
    status: "open",
    pointIndexInSubmodule: 9,
    scanIndex: 1,
  },
  {
    submoduleSlug: "delivery",
    fingerprint: "delivery:dispatch-retry-ssrf",
    title: "Custom artifact callback URL lacks private-IP egress restriction",
    severity: "medium",
    category: "ssrf",
    cwe: "CWE-918",
    impact:
      "Operators with dispatch access could trigger probes against cluster-internal metadata endpoints.",
    description:
      "Webhook notification helper accepts arbitrary URLs without verifying host allowlist.",
    reproduction:
      "Submit a callback URL targeting a cluster-internal service IP in staging.",
    reproductionStatus: "partial",
    status: "open",
    pointIndexInSubmodule: 8,
    scanIndex: 2,
  },
  {
    submoduleSlug: "tracker",
    fingerprint: "tracker:search-regex-dos",
    title: "Unbounded search query length triggers slow ILIKE scan",
    severity: "medium",
    category: "denial-of-service",
    cwe: "CWE-400",
    impact:
      "Very long search strings degrade database latency across Tracker and Forum.",
    description:
      "Search endpoint lacks a maximum length cap before issuing `ILIKE` filters.",
    reproduction:
      "Send a 64 KB `q` parameter to `/api/issues/search` and inspect query duration.",
    reproductionStatus: "ready",
    status: "in_progress",
    pointIndexInSubmodule: 4,
    scanIndex: 2,
  },
  {
    submoduleSlug: "temporal-activities",
    fingerprint: "temporal:activity-error-leak",
    title:
      "Failed external HTTP activity attaches raw request headers in error payload",
    severity: "medium",
    category: "information-disclosure",
    cwe: "CWE-209",
    impact:
      "Temporal UI workflow history could display redacted-adjacent auth metadata.",
    description:
      "Error wrapper serializes the full fetch request options object on non-2xx responses.",
    reproduction:
      "Trigger a 500 from mock upstream in activity unit test and inspect serialized error details.",
    reproductionStatus: "ready",
    status: "open",
    pointIndexInSubmodule: 11,
    scanIndex: 3,
  },
  {
    submoduleSlug: "incidents",
    fingerprint: "incidents:csp-frame-ancestors",
    title: "SSE error responses omit standard nosniff security header",
    severity: "low",
    category: "security-headers",
    cwe: "CWE-693",
    impact: "Minor defense-in-depth gap on 400 JSON error responses.",
    description:
      "Early 400 returns on `/events/stream` do not attach `X-Content-Type-Options: nosniff`.",
    reproduction:
      "Request `/api/incidents/events/stream?incident=bad` and inspect response headers.",
    reproductionStatus: "ready",
    status: "open",
    pointIndexInSubmodule: 10,
    scanIndex: 3,
  },
  {
    submoduleSlug: "flags",
    fingerprint: "flags:cache-ttl-jitter",
    title:
      "Flag evaluation fallback cache retains deleted targeting rules for 60s",
    severity: "low",
    category: "configuration",
    cwe: "CWE-613",
    impact:
      "Emergency flag kill-switch takes up to 60 seconds to propagate to cached workers.",
    description:
      "In-memory SDK cache TTL is fixed at 60s without SSE invalidation.",
    reproduction:
      "Flip a boolean flag off in staging and poll an active worker for 60s.",
    reproductionStatus: "none",
    status: "accepted_risk",
    pointIndexInSubmodule: 10,
    scanIndex: 2,
  },
  {
    submoduleSlug: "scout-api",
    fingerprint: "scout-api:rate-limit-headers",
    title: "Public leaderboard endpoint lacks explicit per-IP rate limiting",
    severity: "medium",
    category: "rate-limiting",
    cwe: "CWE-770",
    impact: "Automated scrapers can amplify Riot API cache misses.",
    description:
      "Cloudflare edge rule covers `/api/auth` but not `/api/leaderboard`.",
    reproduction:
      "Burst 200 requests to `/api/leaderboard` from a test client.",
    reproductionStatus: "partial",
    status: "fixed",
    pointIndexInSubmodule: 0,
    scanIndex: 0,
  },
  {
    submoduleSlug: "alert-dashboard",
    fingerprint: "hub:sse-idle-telemetry",
    title: "Informational: SSE subscriber count exposed in debug health output",
    severity: "info",
    category: "observability",
    cwe: "CWE-200",
    impact: "Tailnet-only diagnostic metric; no sensitive data exposed.",
    description:
      "Recorded during quarterly review as an intentional tailnet observability feature.",
    reproduction: "GET `/readyz/security` from a tailnet host.",
    reproductionStatus: "none",
    status: "open",
    pointIndexInSubmodule: 0,
    scanIndex: 3,
  },
];

export const MONOREPO_SCANS: readonly SeedScan[] = [
  {
    kind: "full-audit",
    title: "Q4 Monorepo Attack Surface Baseline",
    commit: "a1b2c3d4e5f6",
    scope:
      "packages/scout-for-lol, packages/homelab, packages/tasknotes-server",
    summary:
      "Mapped 120 security points across 10 core submodules, verified primary auth boundaries, and logged 4 high/critical items.",
    offsetHours: 96,
    durationMinutes: 42,
    stats: { pointsMapped: 120, verified: 94, findingsOpened: 5 },
  },
  {
    kind: "pr-review",
    title: "PR #5412 Toolkit & Hub Markdown Review",
    commit: "b2c3d4e5f6a1",
    prNumber: 5412,
    scope: "packages/toolkit, packages/alert-dashboard",
    summary:
      "Reviewed command execution helpers in toolkit and markdown rendering sinks across Hub modules.",
    offsetHours: 48,
    durationMinutes: 18,
    stats: { filesReviewed: 27, findingsOpened: 2 },
  },
  {
    kind: "dependency-sweep",
    title: "Bun Lockfile & Supply-Chain Audit",
    commit: "c3d4e5f6a1b2",
    scope: "bun.lock, packages/delivery, packages/tracker, packages/flags",
    summary:
      "Checked workspace dependency overrides, trustedDependencies, and outbound HTTP client allowlists.",
    offsetHours: 24,
    durationMinutes: 15,
    stats: { packagesChecked: 84, findingsOpened: 3 },
  },
  {
    kind: "surface-refresh",
    title: "Staleness Sweep & Header Hardening Verification",
    commit: "d4e5f6a1b2c3",
    scope: "packages/incidents, packages/temporal, packages/alert-dashboard",
    summary:
      "Re-verified changed files from recent commits and recorded remaining stale points for follow-up.",
    offsetHours: 4,
    durationMinutes: 11,
    stats: { pointsReverified: 14, staleMarked: 9, findingsOpened: 2 },
  },
];

export const MONOREPO_LEARNINGS: readonly SeedLearning[] = [
  {
    submoduleSlug: "alert-dashboard",
    title: "Tailscale ingress headers are attribution, never public auth",
    body: "Hub sits behind Tailscale ingress. `Tailscale-User-Login` may only be trusted on tailnet-exclusive routes and must be stripped on any Cloudflare Tunnel ingress.",
    tags: ["tailscale", "auth", "trust-boundary"],
  },
  {
    submoduleSlug: "toolkit",
    title:
      "Always pass argv arrays to Bun.spawn, never interpolated shell strings",
    body: "Branch names, PR titles, and issue keys can contain shell metacharacters. Use `Bun.spawn([cmd, ...args])` directly.",
    tags: ["cli", "command-injection", "bun"],
  },
  {
    submoduleSlug: "scout-api",
    title: "Verify Ed25519 signatures before parsing webhook JSON",
    body: "Read the raw request body once as `ArrayBuffer`, verify the signature header strictly (rejecting missing headers or empty bodies), and only then parse JSON with Zod.",
    tags: ["webhooks", "crypto", "discord"],
  },
  {
    submoduleSlug: "tasknotes-server",
    title: "Scope every attachment and sync query by authenticated vaultId",
    body: "UUIDs are not authorization tokens. Every Prisma `where` clause for vault-owned rows must include `vaultId` from the verified session.",
    tags: ["idor", "prisma", "authorization"],
  },
  {
    submoduleSlug: "temporal-activities",
    title:
      "Never serialize raw fetch headers into Temporal ApplicationFailure details",
    body: "Temporal workflow histories are durable and viewable in the web UI. Catch HTTP errors and include only status code, host, and sanitized path.",
    tags: ["temporal", "secrets", "logging"],
  },
  {
    title:
      "Enum columns stay TEXT in Postgres and parse with Zod on every read",
    body: "Across Hub modules (Incidents, Security), database enum-like columns remain TEXT and are validated via Zod schemas in `prisma-mapping.ts` so corrupt rows fail loudly.",
    tags: ["architecture", "prisma", "zod"],
  },
];
