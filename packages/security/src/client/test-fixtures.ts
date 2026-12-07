/**
 * Shared contract fixtures for Security client tests.
 */
import type {
  AttackSurfaceKpis,
  AttackSurfaceLane,
  AttackSurfaceSubmodule,
  AttackSurfaceTile,
  FindingDetail,
  FindingSummary,
  LearningSummary,
  ProjectSummary,
  ScanSummary,
  SecurityLane,
  SecurityPointSummary,
} from "#shared/contract.ts";

const ISO_NOW = "2026-12-07T18:00:00.000Z";

export function makeProject(
  overrides: Partial<ProjectSummary> = {},
): ProjectSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "monorepo",
    name: "Homelab Monorepo",
    repoUrl: "https://github.com/shepherdjerred/monorepo",
    defaultBranch: "main",
    description: "Production homelab monorepo",
    submoduleCount: 2,
    pointCount: 10,
    verifiedPointCount: 6,
    stalePointCount: 2,
    unverifiedPointCount: 2,
    openFindingCount: 2,
    highCriticalFindingCount: 1,
    scanCount: 3,
    learningCount: 2,
    lastScanAt: ISO_NOW,
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW,
    ...overrides,
  };
}

export function makeTile(
  overrides: Partial<AttackSurfaceTile> = {},
): AttackSurfaceTile {
  return {
    id: "22222222-2222-4222-8222-222222222221",
    key: "alert-dashboard:entry_point:webhook",
    title: "POST /api/webhooks/github",
    filePath: "packages/alert-dashboard/src/server/webhooks.ts",
    symbol: "handleGithubWebhook",
    status: "verified",
    tileTone: "verified",
    openFindingCount: 0,
    highestFindingSeverity: null,
    ...overrides,
  };
}

function makeLane(
  lane: SecurityLane,
  tiles: readonly AttackSurfaceTile[] = [],
): AttackSurfaceLane {
  let verifiedCount = 0;
  let staleCount = 0;
  let unverifiedCount = 0;
  for (const tile of tiles) {
    if (tile.status === "verified") verifiedCount += 1;
    else if (tile.status === "stale") staleCount += 1;
    else unverifiedCount += 1;
  }
  return {
    lane,
    tiles: [...tiles],
    totalCount: tiles.length,
    verifiedCount,
    staleCount,
    unverifiedCount,
  };
}

export function makeSubmodule(
  overrides: Partial<AttackSurfaceSubmodule> = {},
): AttackSurfaceSubmodule {
  const entryTiles = [
    makeTile({
      id: "22222222-2222-4222-8222-222222222201",
      title: "POST /api/webhooks/github",
      status: "verified",
      tileTone: "verified",
    }),
    makeTile({
      id: "22222222-2222-4222-8222-222222222202",
      title: "GET /api/preview",
      status: "stale",
      tileTone: "high_critical",
      openFindingCount: 1,
      highestFindingSeverity: "high",
    }),
  ];
  const sinkTiles = [
    makeTile({
      id: "22222222-2222-4222-8222-222222222203",
      title: "fetchExternalPreview",
      filePath: "packages/alert-dashboard/src/server/preview.ts",
      status: "unverified",
      tileTone: "unverified",
    }),
  ];
  return {
    id: "33333333-3333-4333-8333-333333333331",
    slug: "alert-dashboard",
    name: "Hub Dashboard",
    description: "Ops Hub web console",
    exposure: "tailnet",
    pathGlobs: ["packages/alert-dashboard/**"],
    sortOrder: 1,
    verifiedCount: 1,
    staleCount: 1,
    unverifiedCount: 1,
    totalCount: 3,
    coveragePercent: 33.3,
    openFindingCount: 1,
    highCriticalFindingCount: 1,
    lanes: {
      entry_point: makeLane("entry_point", entryTiles),
      trust_boundary: makeLane("trust_boundary"),
      access_control: makeLane("access_control"),
      sink: makeLane("sink", sinkTiles),
      security_config: makeLane("security_config"),
    },
    ...overrides,
  };
}

export function makeKpis(
  overrides: Partial<AttackSurfaceKpis> = {},
): AttackSurfaceKpis {
  return {
    totalPoints: 10,
    verifiedPoints: 6,
    stalePoints: 2,
    unverifiedPoints: 2,
    verifiedPercent: 60,
    staleUnverifiedPercent: 40,
    openFindings: 2,
    highCriticalFindings: 1,
    mediumFindings: 1,
    ...overrides,
  };
}

export function makePointSummary(
  overrides: Partial<SecurityPointSummary> = {},
): SecurityPointSummary {
  return {
    id: "22222222-2222-4222-8222-222222222202",
    projectId: "11111111-1111-4111-8111-111111111111",
    projectSlug: "monorepo",
    submoduleId: "33333333-3333-4333-8333-333333333331",
    submoduleSlug: "alert-dashboard",
    submoduleName: "Hub Dashboard",
    key: "alert-dashboard:entry_point:preview",
    lane: "entry_point",
    title: "GET /api/preview",
    description: "Fetches URL metadata for link previews.",
    filePath: "packages/alert-dashboard/src/server/preview.ts",
    symbol: "fetchPreview",
    lineStart: 42,
    lineEnd: 68,
    status: "stale",
    verifiedCommit: "abcdef123456",
    verifiedAt: ISO_NOW,
    verifiedBy: null,
    notes: "Needs SSRF IP blocklist verification.",
    metadata: null,
    openFindingCount: 1,
    highestFindingSeverity: "high",
    tileTone: "high_critical",
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW,
    ...overrides,
  };
}

export function makeFinding(
  overrides: Partial<FindingSummary> = {},
): FindingSummary {
  return {
    id: "44444444-4444-4444-8444-444444444401",
    number: 12,
    identifier: "SEC-12",
    projectId: "11111111-1111-4111-8111-111111111111",
    projectSlug: "monorepo",
    submoduleId: "33333333-3333-4333-8333-333333333331",
    submoduleSlug: "alert-dashboard",
    submoduleName: "Hub Dashboard",
    scanId: null,
    fingerprint: "ssrf-preview-endpoint",
    title: "SSRF in link preview fetcher",
    severity: "high",
    category: "ssrf",
    cwe: "CWE-918",
    impact: "Internal tailnet HTTP endpoints reachable from Hub pod",
    reproductionStatus: "ready",
    status: "open",
    commit: "abcdef123456",
    trackerIssueKey: "AI-401",
    pointIds: ["22222222-2222-4222-8222-222222222202"],
    pointCount: 1,
    createdBy: null,
    updatedBy: null,
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW,
    ...overrides,
  };
}

export function makeFindingDetail(
  overrides: Partial<FindingDetail> = {},
): FindingDetail {
  return {
    ...makeFinding(),
    description:
      "The preview handler calls `fetch(url)` without checking resolved private IPs.",
    reproduction:
      "1. Send `GET /api/preview?url=http://169.254.169.254/`\n2. Observe internal response.",
    notes: "Block RFC1918 and link-local ranges.",
    points: [makePointSummary()],
    ...overrides,
  };
}

export function makeScan(overrides: Partial<ScanSummary> = {}): ScanSummary {
  return {
    id: "55555555-5555-4555-8555-555555555501",
    projectId: "11111111-1111-4111-8111-111111111111",
    projectSlug: "monorepo",
    kind: "targeted",
    title: "Hub auth & SSRF pass",
    commit: "abcdef123456",
    prNumber: 142,
    scope: "packages/alert-dashboard",
    summary: "Reviewed **12 entry points** and logged `SEC-12`.",
    stats: { pointsReviewed: 12, findingsOpened: 1 },
    actor: {
      id: "66666666-6666-4666-8666-666666666601",
      key: "agent:claude",
      kind: "agent",
      name: "Claude",
      metadata: null,
      lastSeenAt: ISO_NOW,
    },
    findingCount: 1,
    startedAt: ISO_NOW,
    finishedAt: ISO_NOW,
    createdAt: ISO_NOW,
    ...overrides,
  };
}

export function makeLearning(
  overrides: Partial<LearningSummary> = {},
): LearningSummary {
  return {
    id: "77777777-7777-4777-8777-777777777701",
    projectId: "11111111-1111-4111-8111-111111111111",
    projectSlug: "monorepo",
    submoduleId: "33333333-3333-4333-8333-333333333331",
    submoduleSlug: "alert-dashboard",
    submoduleName: "Hub Dashboard",
    title: "Tailscale ingress injects viewer identity",
    body: "Requests through `tailscale-ingress` always carry verified `Tailscale-User-Login` headers.",
    tags: ["auth", "tailscale"],
    actor: null,
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW,
    ...overrides,
  };
}
