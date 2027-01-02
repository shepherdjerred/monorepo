import { describe, expect, test } from "vitest";
import { parseCiShardPlan } from "./ci-shards.ts";
import { auditRoutes } from "./routes.ts";
import {
  AUDIT_SURFACES,
  auditCiBackendArgs,
  auditCiWorkerArgs,
  auditPreparation,
  parseAuditSelection,
  selectedAuditRoutes,
} from "./selection.ts";

test.each([
  [undefined, ["frontend", "docs-site", "app"]],
  ["public,docs", ["frontend", "docs-site"]],
  ["docs", ["docs-site"]],
  ["public", ["frontend"]],
  ["app", ["app"]],
] as const)(
  "prepares just the servers for %s and their dependencies",
  (requested, sites) => {
    const { surfaces } = parseAuditSelection({
      SCOUT_DESIGN_AUDIT_SURFACES: requested,
    });
    const servers = [...sites, "backend"].map(
      (name) => `@scout-for-lol/${name}`,
    );
    expect(auditPreparation(surfaces)).toEqual({
      install: [
        "@shepherdjerred/monorepo",
        "@shepherdjerred/root-scripts",
        "@scout-for-lol/design-audit",
        ...servers,
        "scout-for-lol",
      ],
      prerequisites: servers.map((name) => `${name}^...`),
    });
  },
);

describe("parseAuditSelection", () => {
  test("selects the complete audit when nothing is set", () => {
    expect(parseAuditSelection({})).toEqual({
      surfaces: AUDIT_SURFACES,
      goldenOnly: false,
      projects: [],
    });
    expect(selectedAuditRoutes(auditRoutes(), parseAuditSelection({}))).toEqual(
      auditRoutes(),
    );
  });

  test("keeps boot order whatever order the surfaces are listed in", () => {
    expect(
      parseAuditSelection({ SCOUT_DESIGN_AUDIT_SURFACES: "app, public" })
        .surfaces,
    ).toEqual(["public", "app"]);
  });

  test("narrows to the golden routes of the requested surfaces", () => {
    const selection = parseAuditSelection({
      SCOUT_DESIGN_AUDIT_SURFACES: "docs",
      SCOUT_DESIGN_AUDIT_GOLDEN_ONLY: "true",
      SCOUT_DESIGN_AUDIT_PROJECTS: "chromium-desktop,chromium-mobile",
    });
    expect(selection.projects).toEqual(["chromium-desktop", "chromium-mobile"]);
    const routes = selectedAuditRoutes(auditRoutes(), selection);
    expect(routes.length).toBeGreaterThan(0);
    expect(
      routes.every((route) => route.surface === "docs" && route.golden),
    ).toBe(true);
    expect(routes.map((route) => route.name)).toContain("docs-home");
    expect(routes.map((route) => route.name)).not.toContain("privacy");
  });

  test("every surface keeps at least one golden route for the pull-request check", () => {
    for (const surface of AUDIT_SURFACES) {
      const routes = selectedAuditRoutes(
        auditRoutes(),
        parseAuditSelection({
          SCOUT_DESIGN_AUDIT_SURFACES: surface,
          SCOUT_DESIGN_AUDIT_GOLDEN_ONLY: "true",
        }),
      );
      expect(routes.length, surface).toBeGreaterThan(0);
    }
  });

  test.each([
    { SCOUT_DESIGN_AUDIT_SURFACES: "public,mobile" },
    { SCOUT_DESIGN_AUDIT_PROJECTS: "firefox-desktop" },
    { SCOUT_DESIGN_AUDIT_GOLDEN_ONLY: "yes" },
  ])("rejects %j", (environment) => {
    expect(() => parseAuditSelection(environment)).toThrow(
      "SCOUT_DESIGN_AUDIT",
    );
  });
});

function workersFor(env: Record<string, string>) {
  return auditCiWorkerArgs(
    parseAuditSelection(env),
    parseCiShardPlan(env).count,
    env,
  );
}

describe("auditCiWorkerArgs", () => {
  const publicCheck = {
    CI: "true",
    SCOUT_DESIGN_AUDIT_SURFACES: "public",
    SCOUT_DESIGN_AUDIT_GOLDEN_ONLY: "true",
    SCOUT_DESIGN_AUDIT_PROJECTS: "chromium-desktop,chromium-mobile",
    SCOUT_DESIGN_AUDIT_SHARD_COUNT: "1",
    SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS: "",
  };

  test("pairs the read-only public goldens in one CI shard", () => {
    expect(workersFor(publicCheck)).toEqual(["--workers=2"]);
    const routes = selectedAuditRoutes(
      auditRoutes(),
      parseAuditSelection(publicCheck),
    );
    expect(routes).toHaveLength(9);
    expect(routes.every((route) => !route.authenticated)).toBe(true);
  });

  test("keeps Playwright's configured worker count for the full nightly", () => {
    expect(workersFor({ CI: "true" })).toEqual([]);
  });

  test.each([
    { CI: "false" },
    { SCOUT_DESIGN_AUDIT_SURFACES: "public,docs" },
    { SCOUT_DESIGN_AUDIT_SURFACES: "docs" },
    { SCOUT_DESIGN_AUDIT_SURFACES: "app" },
    { SCOUT_DESIGN_AUDIT_SHARD_COUNT: "2", SCOUT_DESIGN_AUDIT_SHARDS: "1-1" },
    { SCOUT_DESIGN_AUDIT_GOLDEN_ONLY: "" },
    { SCOUT_DESIGN_AUDIT_PROJECTS: "" },
    { SCOUT_DESIGN_AUDIT_PROJECTS: "chromium-desktop" },
    { SCOUT_DESIGN_AUDIT_PROJECTS: "chromium-mobile,chromium-mobile" },
    { SCOUT_DESIGN_AUDIT_PROJECTS: "chromium-desktop,webkit-mobile" },
    { SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS: "changed" },
  ])("keeps configured workers with %j", (overrides) => {
    expect(workersFor({ ...publicCheck, ...overrides })).toEqual([]);
  });
});

describe("auditCiBackendArgs", () => {
  test.each(["public", "docs"] as const)(
    "%s proxies session state to the isolated backend without starting the SPA",
    (surface) => {
      expect(auditCiBackendArgs([surface])).toEqual([
        "--backend-port",
        "5180",
        "--no-discord-gateway",
        "--web-port",
        "5181",
        "--no-web",
      ]);
    },
  );

  test("the app and both Astro sites can share one app and backend boot", () => {
    expect(auditCiBackendArgs(AUDIT_SURFACES)).toEqual([
      "--backend-port",
      "3000",
      "--no-discord-gateway",
      "--web-port",
      "5180",
    ]);
  });
});
