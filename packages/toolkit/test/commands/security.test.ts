import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  FindingDetailSchema,
  FindingSummarySchema,
  LearningSummarySchema,
  PointConnectionSummarySchema,
  ProjectSummarySchema,
  ScanSummarySchema,
  SecurityPointDetailSchema,
  SecurityPointSummarySchema,
  SubmoduleSummarySchema,
  type ActorInput,
} from "@shepherdjerred/security/contract";
import { securityApi } from "#lib/security/client.ts";
import { resolveSecurityBaseUrl } from "#lib/security/runtime.ts";
import {
  bunGitDiffRunner,
  resolveGitRepoRoot,
  type GitDiffRunner,
} from "#lib/security/stale.ts";
import type { SecurityCommandContext } from "#commands/security/context.ts";
import { SECURITY_EXIT } from "#commands/security/options.ts";
import { executeSecurityCommand } from "#commands/security/handler.ts";
import {
  createTempGitRepo,
  runGit,
  serveSecurityHub,
  type SecurityHub,
} from "#test/support/security-hub.ts";

const TEST_ACTOR: ActorInput = {
  key: "claude-code:test-session",
  kind: "agent",
  name: "Security Test Agent",
  metadata: { harness: "claude-code", model: "claude-sonnet-4" },
};

const hubs: SecurityHub[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.stop();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function startHub(): Promise<SecurityHub> {
  const hub = await serveSecurityHub();
  hubs.push(hub);
  return hub;
}

function makeContext(
  hub: SecurityHub,
  overrides: {
    stdin?: string;
    gitDiff?: GitDiffRunner;
    repoRoot?: string;
  } = {},
): SecurityCommandContext {
  return {
    url: hub.url,
    api: securityApi(hub.url),
    actor: () => Promise.resolve(TEST_ACTOR),
    readStdin: () => Promise.resolve(overrides.stdin ?? ""),
    gitDiff: overrides.gitDiff ?? bunGitDiffRunner,
    resolveRepoRoot: (explicitDir) =>
      explicitDir === undefined
        ? Promise.resolve(overrides.repoRoot ?? process.cwd())
        : resolveGitRepoRoot(explicitDir),
  };
}

function runCli(
  hub: SecurityHub,
  subcommand: string | undefined,
  args: string[],
  overrides: {
    stdin?: string;
    gitDiff?: GitDiffRunner;
    repoRoot?: string;
  } = {},
) {
  return executeSecurityCommand(
    () => Promise.resolve(makeContext(hub, overrides)),
    subcommand,
    args,
  );
}

const DEFAULT_DEMO_POINTS = [
  {
    submoduleSlug: "auth",
    lane: "entry_point",
    title: "Login endpoint",
    filePath: "src/routes/login.ts",
    status: "verified",
    verifiedCommit: "aaaa1111",
  },
  {
    submoduleSlug: "auth",
    lane: "sink",
    title: "SQL lookup",
    filePath: "src/routes/sql.ts",
    status: "unverified",
  },
] as const;

async function upsertPointsBatch(
  hub: SecurityHub,
  points: readonly Record<string, unknown>[] = DEFAULT_DEMO_POINTS,
  project = "demo-app",
) {
  const res = await runCli(
    hub,
    "points",
    ["upsert", "--project", project, "--file", "-"],
    { stdin: JSON.stringify(points) },
  );
  expect(res.exitCode).toBe(SECURITY_EXIT.ok);
  return SecurityPointSummarySchema.array().parse(res.json);
}

async function seedDemoProject(hub: SecurityHub, slug = "demo-app") {
  const projRes = await runCli(hub, "projects", [
    "upsert",
    "--slug",
    slug,
    "--name",
    "Demo App",
    "--repo-url",
    "https://github.com/example/demo-app",
    "--default-branch",
    "main",
    "--description",
    "Demo attack surface",
  ]);
  expect(projRes.exitCode).toBe(SECURITY_EXIT.ok);
  const subRes = await runCli(hub, "submodules", [
    "upsert",
    "--project",
    slug,
    "--slug",
    "auth",
    "--name",
    "Authentication",
    "--exposure",
    "public",
    "--path-glob",
    "src/routes/**",
  ]);
  expect(subRes.exitCode).toBe(SECURITY_EXIT.ok);
  return {
    project: ProjectSummarySchema.parse(projRes.json),
    submodule: SubmoduleSummarySchema.parse(subRes.json),
  };
}

describe("URL resolution", () => {
  test("prefers --url over HUB_URL over OPS_DASHBOARD_URL", async () => {
    expect(
      await resolveSecurityBaseUrl({
        url: "http://127.0.0.1:4321/",
        env: {
          HUB_URL: "http://127.0.0.1:9999",
          OPS_DASHBOARD_URL: "http://127.0.0.1:8888",
        },
      }),
    ).toBe("http://127.0.0.1:4321");

    expect(
      await resolveSecurityBaseUrl({
        env: {
          HUB_URL: "http://127.0.0.1:9999/",
          OPS_DASHBOARD_URL: "http://127.0.0.1:8888",
        },
      }),
    ).toBe("http://127.0.0.1:9999");

    expect(
      await resolveSecurityBaseUrl({
        env: {
          OPS_DASHBOARD_URL: "http://127.0.0.1:8888/",
        },
      }),
    ).toBe("http://127.0.0.1:8888");
  });
});

describe("toolkit security help and errors", () => {
  test("help works at root and per-subcommand without hitting network", async () => {
    const hub = await startHub();
    const rootHelp = await runCli(hub, "--help", []);
    expect(rootHelp.exitCode).toBe(SECURITY_EXIT.ok);
    expect(rootHelp.text).toContain("toolkit security <COMMAND>");

    const findingsHelp = await runCli(hub, "findings", ["--help"]);
    expect(findingsHelp.exitCode).toBe(SECURITY_EXIT.ok);
    expect(findingsHelp.text).toContain("toolkit security findings");

    const pointsHelp = await runCli(hub, "points", ["upsert", "-h"]);
    expect(pointsHelp.exitCode).toBe(SECURITY_EXIT.ok);
    expect(pointsHelp.text).toContain("--file <path|->");
  });

  test("returns exit 2 for usage errors and exit 1 for server refusals", async () => {
    const hub = await startHub();

    const unknownCmd = await runCli(hub, "nope", []);
    expect(unknownCmd.exitCode).toBe(SECURITY_EXIT.usage);

    const missingProject = await runCli(hub, "summary", []);
    expect(missingProject.exitCode).toBe(SECURITY_EXIT.usage);

    const badLane = await runCli(hub, "points", [
      "list",
      "--project",
      "monorepo",
      "--lane",
      "invalid_lane",
    ]);
    expect(badLane.exitCode).toBe(SECURITY_EXIT.usage);

    const notFound = await runCli(hub, "projects", ["get", "does-not-exist"]);
    expect(notFound.exitCode).toBe(SECURITY_EXIT.failure);
    expect(notFound.text).toContain("NOT_FOUND");
  });
});

describe("toolkit security projects, submodules, and points", () => {
  test("manages projects, submodules, points (flags + batch stdin), and connections", async () => {
    const hub = await startHub();
    const { project, submodule } = await seedDemoProject(hub);
    expect(project.slug).toBe("demo-app");
    expect(submodule.pathGlobs).toEqual(["src/routes/**"]);

    const getProject = await runCli(hub, "projects", ["get", "demo-app"]);
    expect(ProjectSummarySchema.parse(getProject.json).name).toBe("Demo App");

    const listProjects = await runCli(hub, "projects", ["list"]);
    expect(
      ProjectSummarySchema.array()
        .parse(listProjects.json)
        .some((p) => p.slug === "demo-app"),
    ).toBe(true);

    const listSubs = await runCli(hub, "submodules", [
      "list",
      "--project",
      "demo-app",
    ]);
    expect(SubmoduleSummarySchema.array().parse(listSubs.json)).toHaveLength(1);

    const singlePointRes = await runCli(hub, "points", [
      "upsert",
      "--project",
      "demo-app",
      "--submodule",
      "auth",
      "--lane",
      "entry_point",
      "--title",
      "POST /login handler",
      "--file-path",
      "src/routes/login.ts",
      "--symbol",
      "login",
      "--line-start",
      "1",
      "--line-end",
      "10",
      "--status",
      "verified",
      "--verified-commit",
      "aaaa1111",
      "--notes",
      "Checked credential parsing",
    ]);
    expect(singlePointRes.exitCode).toBe(SECURITY_EXIT.ok);
    const [loginPoint] = SecurityPointSummarySchema.array().parse(
      singlePointRes.json,
    );
    expect(loginPoint?.verifiedCommit).toBe("aaaa1111");

    const batchJson = JSON.stringify([
      {
        submoduleSlug: "auth",
        lane: "sink",
        title: "SQL user lookup",
        filePath: "src/routes/sql.ts",
        symbol: "runQuery",
        status: "verified",
        verifiedCommit: "aaaa1111",
      },
      {
        submoduleSlug: "auth",
        lane: "access_control",
        title: "Session middleware",
        filePath: "src/routes/session.ts",
        status: "unverified",
      },
    ]);
    const batchPointRes = await runCli(
      hub,
      "points",
      ["upsert", "--project", "demo-app", "--file", "-"],
      { stdin: batchJson },
    );
    expect(batchPointRes.exitCode).toBe(SECURITY_EXIT.ok);
    const batchPoints = SecurityPointSummarySchema.array().parse(
      batchPointRes.json,
    );
    expect(batchPoints).toHaveLength(2);
    const sqlPoint = batchPoints.find((p) => p.lane === "sink");
    expect(sqlPoint).toBeDefined();

    const connectRes = await runCli(hub, "points", [
      "connect",
      "--project",
      "demo-app",
      "--from",
      loginPoint!.id,
      "--to",
      sqlPoint!.id,
      "--relation",
      "flows_to",
      "--note",
      "Login passes email into SQL query",
    ]);
    expect(connectRes.exitCode).toBe(SECURITY_EXIT.ok);
    const connection = PointConnectionSummarySchema.parse(connectRes.json);

    const detailRes = await runCli(hub, "points", ["get", loginPoint!.id]);
    const detail = SecurityPointDetailSchema.parse(detailRes.json);
    expect(detail.outgoing).toHaveLength(1);
    expect(detail.outgoing[0]?.toPointId).toBe(sqlPoint!.id);

    const disconnectRes = await runCli(hub, "points", [
      "disconnect",
      connection.id,
    ]);
    expect(disconnectRes.exitCode).toBe(SECURITY_EXIT.ok);

    const deletePointRes = await runCli(hub, "points", [
      "delete",
      loginPoint!.id,
    ]);
    expect(deletePointRes.exitCode).toBe(SECURITY_EXIT.ok);

    const deleteSubRes = await runCli(hub, "submodules", [
      "delete",
      "auth",
      "--project",
      "demo-app",
    ]);
    expect(deleteSubRes.exitCode).toBe(SECURITY_EXIT.ok);

    const deleteProjRes = await runCli(hub, "projects", ["delete", "demo-app"]);
    expect(deleteProjRes.exitCode).toBe(SECURITY_EXIT.ok);
  });
});

describe("toolkit security findings", () => {
  test("manages findings via flags and --file -, including get, update, focus list, and delete", async () => {
    const hub = await startHub();
    await seedDemoProject(hub);
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "toolkit-sec-fnd-"));
    tempDirs.push(tempDir);

    const points = await upsertPointsBatch(hub);

    const descFile = path.join(tempDir, "finding-desc.md");
    await writeFile(descFile, "Unsanitized email reaches raw SQL query.");
    const upsertFindingRes = await runCli(hub, "findings", [
      "upsert",
      "--project",
      "demo-app",
      "--submodule",
      "auth",
      "--title",
      "SQL injection in login query",
      "--severity",
      "high",
      "--category",
      "injection",
      "--cwe",
      "CWE-89",
      "--fingerprint",
      "demo-app:auth:sqli-login",
      "--impact",
      "Authentication bypass",
      "--description-file",
      descFile,
      "--reproduction",
      "POST /login with crafted email",
      "--reproduction-status",
      "ready",
      "--commit",
      "aaaa1111",
      "--point-id",
      points[0]!.id,
      "--point-id",
      points[1]!.id,
    ]);
    expect(upsertFindingRes.exitCode).toBe(SECURITY_EXIT.ok);
    const finding = FindingDetailSchema.parse(upsertFindingRes.json);
    expect(finding.points).toHaveLength(2);
    expect(finding.description).toBe(
      "Unsanitized email reaches raw SQL query.",
    );

    const getFindingRes = await runCli(hub, "findings", [
      "get",
      finding.identifier,
    ]);
    expect(FindingDetailSchema.parse(getFindingRes.json).id).toBe(finding.id);

    const updateFindingRes = await runCli(hub, "findings", [
      "update",
      finding.identifier,
      "--status",
      "in_progress",
      "--tracker-issue",
      "AI-404",
      "--notes",
      "Fix PR in flight",
    ]);
    const updatedFinding = FindingDetailSchema.parse(updateFindingRes.json);
    expect(updatedFinding.status).toBe("in_progress");
    expect(updatedFinding.trackerIssueKey).toBe("AI-404");

    const fileFindingRes = await runCli(
      hub,
      "findings",
      ["upsert", "--project", "demo-app", "--file", "-"],
      {
        stdin: JSON.stringify({
          submoduleSlug: "auth",
          title: "Missing rate limit on login",
          severity: "medium",
          category: "rate-limiting",
        }),
      },
    );
    expect(FindingDetailSchema.parse(fileFindingRes.json).severity).toBe(
      "medium",
    );

    const focusListRes = await runCli(hub, "findings", [
      "list",
      "--project",
      "demo-app",
      "--focus",
    ]);
    const focusFindings = FindingSummarySchema.array().parse(focusListRes.json);
    expect(focusFindings).toHaveLength(1);
    expect(focusFindings[0]?.identifier).toBe(finding.identifier);

    const deleteFindingRes = await runCli(hub, "findings", [
      "delete",
      finding.identifier,
    ]);
    expect(deleteFindingRes.exitCode).toBe(SECURITY_EXIT.ok);
  });
});

describe("toolkit security scans, learnings, and summary", () => {
  test("logs scans, manages learnings, and reports compact summary", async () => {
    const hub = await startHub();
    await seedDemoProject(hub);

    await upsertPointsBatch(hub);

    await runCli(hub, "findings", [
      "upsert",
      "--project",
      "demo-app",
      "--submodule",
      "auth",
      "--title",
      "High finding",
      "--severity",
      "high",
      "--category",
      "injection",
    ]);
    await runCli(hub, "findings", [
      "upsert",
      "--project",
      "demo-app",
      "--submodule",
      "auth",
      "--title",
      "Medium finding",
      "--severity",
      "medium",
      "--category",
      "rate-limiting",
    ]);

    const logScanRes = await runCli(hub, "scans", [
      "log",
      "--project",
      "demo-app",
      "--title",
      "Initial auth review",
      "--kind",
      "manual",
      "--commit",
      "aaaa1111",
      "--pr",
      "42",
      "--scope",
      "src/routes/*",
      "--summary",
      "Reviewed login and SQL helpers",
      "--stats-json",
      '{"pointsVerified":1,"findingsOpened":2}',
    ]);
    const scan = ScanSummarySchema.parse(logScanRes.json);
    expect(scan.prNumber).toBe(42);

    const getScanRes = await runCli(hub, "scans", ["get", scan.id]);
    expect(ScanSummarySchema.parse(getScanRes.json).title).toBe(
      "Initial auth review",
    );
    const listScansRes = await runCli(hub, "scans", [
      "list",
      "--project",
      "demo-app",
    ]);
    expect(ScanSummarySchema.array().parse(listScansRes.json)).toHaveLength(1);

    const addLearningRes = await runCli(hub, "learnings", [
      "add",
      "--project",
      "demo-app",
      "--submodule",
      "auth",
      "--title",
      "Raw SQL bypasses ORM escaping",
      "--body",
      "Always use parameterized queries.",
      "--tag",
      "sql",
      "--tag",
      "auth",
    ]);
    const learning = LearningSummarySchema.parse(addLearningRes.json);
    expect(learning.tags).toEqual(["sql", "auth"]);

    const updateLearningRes = await runCli(hub, "learnings", [
      "update",
      learning.id,
      "--project",
      "demo-app",
      "--title",
      "Raw SQL bypasses ORM escaping (updated)",
      "--body",
      "Use parameterized queries everywhere.",
      "--tag",
      "sql",
    ]);
    expect(LearningSummarySchema.parse(updateLearningRes.json).title).toContain(
      "updated",
    );

    const listLearningsRes = await runCli(hub, "learnings", [
      "list",
      "--project",
      "demo-app",
      "--tag",
      "sql",
    ]);
    expect(
      LearningSummarySchema.array().parse(listLearningsRes.json),
    ).toHaveLength(1);

    const summaryRes = await runCli(hub, "summary", ["--project", "demo-app"]);
    expect(summaryRes.exitCode).toBe(SECURITY_EXIT.ok);
    const summary = z
      .object({
        kpis: z.object({
          totalPoints: z.number(),
          verifiedPoints: z.number(),
          unverifiedPoints: z.number(),
        }),
        openFindingsBySeverity: z.object({
          high: z.number(),
          medium: z.number(),
          total: z.number(),
        }),
        recentScans: z.array(z.unknown()),
        learningsCount: z.number(),
      })
      .parse(summaryRes.json);
    expect(summary.kpis).toEqual({
      totalPoints: 2,
      verifiedPoints: 1,
      unverifiedPoints: 1,
    });
    expect(summary.openFindingsBySeverity).toEqual({
      high: 1,
      medium: 1,
      total: 2,
    });
    expect(summary.recentScans).toHaveLength(1);
    expect(summary.learningsCount).toBe(1);

    const deleteLearningRes = await runCli(hub, "learnings", [
      "delete",
      learning.id,
    ]);
    expect(deleteLearningRes.exitCode).toBe(SECURITY_EXIT.ok);
    const deleteScanRes = await runCli(hub, "scans", ["delete", scan.id]);
    expect(deleteScanRes.exitCode).toBe(SECURITY_EXIT.ok);
  });
});

describe("toolkit security stale", () => {
  test("detects stale points from real git diff and marks them stale with --mark", async () => {
    const hub = await startHub();
    await seedDemoProject(hub);
    const { repoDir, headSha: baseSha } = await createTempGitRepo(
      "toolkit-sec-git-",
      {
        "src/routes/login.ts": "export const login = () => 'v1';\n",
        "src/routes/sql.ts": "export const runQuery = () => 'v1';\n",
      },
      "initial surface",
    );
    tempDirs.push(repoDir);

    const points = await upsertPointsBatch(hub, [
      {
        submoduleSlug: "auth",
        lane: "entry_point",
        title: "POST /login",
        filePath: "src/routes/login.ts",
        status: "verified",
        verifiedCommit: baseSha,
      },
      {
        submoduleSlug: "auth",
        lane: "sink",
        title: "SQL lookup",
        filePath: "src/routes/sql.ts",
        status: "verified",
        verifiedCommit: baseSha,
      },
    ]);
    const loginPoint = points.find((p) => p.filePath === "src/routes/login.ts");
    expect(loginPoint).toBeDefined();

    await writeFile(
      path.join(repoDir, "src/routes/login.ts"),
      "export const login = () => 'v2';\n",
    );
    await runGit(repoDir, ["add", "src/routes/login.ts"]);
    await runGit(repoDir, ["commit", "-m", "touch login"]);

    const staleDryRes = await runCli(hub, "stale", [
      "--project",
      "demo-app",
      "--repo-root",
      repoDir,
    ]);
    expect(staleDryRes.exitCode).toBe(SECURITY_EXIT.ok);
    const staleDry = z
      .object({
        stalePoints: z.array(SecurityPointSummarySchema),
        marked: z.boolean(),
        markedCount: z.number(),
      })
      .parse(staleDryRes.json);
    expect(staleDry.stalePoints.map((p) => p.id)).toEqual([loginPoint!.id]);
    expect(staleDry.marked).toBe(false);
    expect(staleDry.markedCount).toBe(0);

    const staleMarkRes = await runCli(hub, "stale", [
      "--project",
      "demo-app",
      "--repo-root",
      repoDir,
      "--mark",
    ]);
    expect(staleMarkRes.exitCode).toBe(SECURITY_EXIT.ok);
    const staleMarked = z
      .object({
        stalePoints: z.array(SecurityPointSummarySchema),
        marked: z.boolean(),
        markedCount: z.number(),
        markedPointIds: z.array(z.string()),
      })
      .parse(staleMarkRes.json);
    expect(staleMarked.marked).toBe(true);
    expect(staleMarked.markedCount).toBe(1);
    expect(staleMarked.markedPointIds).toEqual([loginPoint!.id]);

    const afterStale = await runCli(hub, "points", ["get", loginPoint!.id]);
    expect(SecurityPointDetailSchema.parse(afterStale.json).status).toBe(
      "stale",
    );
  });
});
