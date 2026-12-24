import path from "node:path";
import { describe, expect, test } from "vitest";

const SRC_ROOT = path.resolve(import.meta.dirname, "../..");
const TRANSPILER = new Bun.Transpiler({ loader: "ts" });

/**
 * Closed-world production allowlist for runtime imports of
 * `#src/database/tenancy/unscoped.ts` (`unscopedPrisma`).
 *
 * Every module outside this list must use the tenant-scoped `prisma` client
 * from `#src/database/index.ts`. Stale entries fail this test so the escape
 * hatch shrinks over time and never silently widens.
 */
const UNSCOPED_PRISMA_ALLOWLIST = new Set<string>([
  "dares/evaluation/dare-match-timeline-need.ts",
  "dares/evaluation/dare-postmatch-timeline.ts",
  "dares/lifecycle/dare-activation.ts",
  "dares/lifecycle/dare-rank-capture.ts",
  "dares/presentation/dare-callout.ts",
  "dares/settlement/dare-settle.ts",
  "dares/settlement/dare-sweep.ts",
  "database/account-cursors.ts",
  "database/player-accounts.ts",
  "database/subscribed-channels.ts",
  "discord/scout/confirm-creation.ts",
  "durable/match/intent-expiry.ts",
  "evidence/result-accounts.ts",
  "league/clash/access.ts",
  "league/initial-history/worker.ts",
  "league/initial-history/workflow-page.ts",
  "league/tasks/cleanup/prune-players.ts",
  "league/tasks/cleanup/reconcile-removed-guilds.ts",
  "league/tasks/cleanup/validate-data.ts",
  "league/tasks/competition/daily-update.ts",
  "league/tasks/competition/durable-announcements.ts",
  "league/tasks/competition/lifecycle.ts",
  "league/tasks/maintenance/refresh-match-times.ts",
  "league/tasks/postmatch/index.ts",
  "league/tasks/postmatch/match-history-polling.ts",
  "league/tasks/recovery/offline-notification.ts",
  "lib/riot/summoner-index.ts",
  "progression/duels/series-workflow-state.ts",
  "progression/hall/evaluate-match.ts",
  "progression/reconcile.ts",
  "report-lake/compactor.ts",
  "reports/schedule/schedule-reconciler.ts",
  "runtime/subsystems.ts",
  "scout-client/access/policy.ts",
  "scout-client/alias-attempts/identity-alias-attempts.ts",
  "scout-client/game-results.ts",
  "scout-client/ingress.ts",
  "scout-client/observation-identity.ts",
  "scout-client/replay/evidence.ts",
  "scout-client/revalidation.ts",
  "temporal/activities.ts",
  "temporal/match/match-archive.ts",
  "temporal/match/match-commits.ts",
  "temporal/match/match-context.ts",
  "temporal/match/match-effects.ts",
  "temporal/notification-lane/notification-render.ts",
  "temporal/notification-lane/notification-transitions.ts",
  "temporal/notification/account-preference.ts",
  "temporal/notification/channel-guild.ts",
  "temporal/notification/notification-presentation.ts",
  "temporal/notification/subscription-guild.ts",
  "temporal/prematch/prematch-context.ts",
  "temporal/prematch/prematch-reads.ts",
  "temporal/prematch/prematch-resume.ts",
  "temporal/report-activity.ts",
  "trpc/image-routes.ts",
  "trpc/router/feedback.router.ts",
]);

/**
 * Only the database composition root and the unscoped proxy itself may import
 * `createUnscopedPrismaClient` from `database/tenancy/client-factory.ts`.
 */
const CLIENT_FACTORY_ALLOWLIST = new Set<string>([
  "database/index.ts",
  "database/tenancy/unscoped.ts",
]);

/**
 * Only the database roster loader and auth/feature-flag guards may construct
 * branded `GuildTrackedRoster` or `AuthorizedGuildScope` tokens.
 */
const SCOPE_CONSTRUCTOR_ALLOWLIST = new Set<string>([
  "database/player-accounts.ts",
  "explore/gated-tools.ts",
  "league/clash/access.ts",
  "progression/challenges/access.ts",
]);

const SCOPE_CONSTRUCTOR_PATTERN =
  /\b(?:createGuildTrackedRoster|createAuthorizedGuildScope)\b/u;

function isTestOrFixture(relPath: string): boolean {
  return (
    relPath.startsWith("testing/") ||
    relPath.endsWith(".test.ts") ||
    relPath.endsWith(".test-d.ts") ||
    relPath.endsWith(".integration.test.ts") ||
    relPath.endsWith(".test-fixtures.ts")
  );
}

function normalizeSpecifier(relPath: string, specifier: string): string {
  if (specifier.startsWith("#src/")) {
    return specifier.slice("#src/".length);
  }
  if (specifier.startsWith(".")) {
    return path.posix.normalize(
      path.posix.join(path.posix.dirname(relPath), specifier),
    );
  }
  return specifier;
}

type BoundaryViolation = {
  file: string;
  target: string;
  kind: string;
};

function isModule(target: string, stem: string): boolean {
  return target === `${stem}.ts` || target === stem;
}

function usesForbiddenScopeImport(kind: string, source: string): boolean {
  return (
    kind === "dynamic-import" ||
    SCOPE_CONSTRUCTOR_PATTERN.test(source) ||
    /\*\s+as\b/u.test(source)
  );
}

function recordIfDisallowed(
  candidate: BoundaryViolation,
  allowlist: ReadonlySet<string>,
  violations: BoundaryViolation[],
): void {
  if (!allowlist.has(candidate.file)) {
    violations.push(candidate);
  }
}

function scanSourceViolations(
  relPath: string,
  source: string,
): {
  usesUnscoped: boolean;
  usesClientFactory: boolean;
  usesScopeConstructors: boolean;
  violations: BoundaryViolation[];
} {
  const imports = TRANSPILER.scanImports(source);
  const violations: BoundaryViolation[] = [];
  let usesUnscoped = false;
  let usesClientFactory = false;
  let usesScopeConstructors = false;

  for (const imp of imports) {
    const target = normalizeSpecifier(relPath, imp.path);
    const candidate = { file: relPath, target, kind: imp.kind };
    if (isModule(target, "database/tenancy/unscoped")) {
      usesUnscoped = true;
      recordIfDisallowed(candidate, UNSCOPED_PRISMA_ALLOWLIST, violations);
    }
    if (isModule(target, "database/tenancy/client-factory")) {
      usesClientFactory = true;
      recordIfDisallowed(candidate, CLIENT_FACTORY_ALLOWLIST, violations);
    }
    if (
      isModule(target, "database/tenancy/scope") &&
      usesForbiddenScopeImport(imp.kind, source)
    ) {
      usesScopeConstructors = true;
      recordIfDisallowed(candidate, SCOPE_CONSTRUCTOR_ALLOWLIST, violations);
    }
  }

  return {
    usesUnscoped,
    usesClientFactory,
    usesScopeConstructors,
    violations,
  };
}

async function listProductionFiles(): Promise<string[]> {
  const glob = new Bun.Glob("**/*.ts");
  const files: string[] = [];
  for await (const match of glob.scan({ cwd: SRC_ROOT })) {
    const normalized = match.replaceAll("\\", "/");
    if (!isTestOrFixture(normalized)) {
      files.push(normalized);
    }
  }
  return files.toSorted((left, right) => left.localeCompare(right));
}

describe("backend tenant-isolation import boundaries", () => {
  test("every runtime import of unscopedPrisma, client-factory, and scope constructors is in its closed-world allowlist with zero stale entries", async () => {
    const files = await listProductionFiles();
    const allViolations: BoundaryViolation[] = [];
    const observedUnscoped = new Set<string>();
    const observedClientFactory = new Set<string>();
    const observedScopeConstructors = new Set<string>();

    for (const relPath of files) {
      const source = await Bun.file(path.join(SRC_ROOT, relPath)).text();
      const scanned = scanSourceViolations(relPath, source);
      allViolations.push(...scanned.violations);
      if (scanned.usesUnscoped) observedUnscoped.add(relPath);
      if (scanned.usesClientFactory) observedClientFactory.add(relPath);
      if (scanned.usesScopeConstructors) observedScopeConstructors.add(relPath);
    }

    expect(allViolations).toEqual([]);
    expect(
      [...UNSCOPED_PRISMA_ALLOWLIST].filter(
        (file) => !observedUnscoped.has(file),
      ),
    ).toEqual([]);
    expect(
      [...CLIENT_FACTORY_ALLOWLIST].filter(
        (file) => !observedClientFactory.has(file),
      ),
    ).toEqual([]);
    expect(
      [...SCOPE_CONSTRUCTOR_ALLOWLIST].filter(
        (file) => !observedScopeConstructors.has(file),
      ),
    ).toEqual([]);
  });

  test("rejects unauthorized static, dynamic, relative, client-factory, and scope-constructor imports", () => {
    const cases: { file: string; source: string; expectedTarget: string }[] = [
      {
        file: "trpc/router/evil.router.ts",
        source: `import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";\nexport const x = unscopedPrisma;`,
        expectedTarget: "database/tenancy/unscoped.ts",
      },
      {
        file: "trpc/router/dynamic.router.ts",
        source: `export async function f() { return await import("#src/database/tenancy/unscoped.ts"); }`,
        expectedTarget: "database/tenancy/unscoped.ts",
      },
      {
        file: "trpc/router/relative.router.ts",
        source: `import { createUnscopedPrismaClient } from "../../database/tenancy/client-factory.ts";\nexport const db = createUnscopedPrismaClient();`,
        expectedTarget: "database/tenancy/client-factory.ts",
      },
      {
        file: "discord/commands/forged-roster.ts",
        source: `import { createGuildTrackedRoster } from "#src/database/tenancy/scope.ts";\nexport const f = createGuildTrackedRoster;`,
        expectedTarget: "database/tenancy/scope.ts",
      },
    ];

    for (const testCase of cases) {
      const scanned = scanSourceViolations(testCase.file, testCase.source);
      expect(scanned.violations).toEqual([
        expect.objectContaining({
          file: testCase.file,
          target: testCase.expectedTarget,
        }),
      ]);
    }
  });
});
