import { describe, expect, test } from "vitest";
import { auditRoutes } from "./routes.ts";
import {
  AUDIT_SURFACES,
  auditCiBackendArgs,
  parseAuditSelection,
  selectedAuditRoutes,
} from "./selection.ts";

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
