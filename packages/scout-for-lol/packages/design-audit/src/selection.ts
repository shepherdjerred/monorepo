import type { AuditRoute, AuditSurface } from "#src/app-routes.ts";
import { auditProjects } from "#src/matrix.ts";

/** Every surface the audit can boot, in boot order. */
export const AUDIT_SURFACES = [
  "public",
  "docs",
  "app",
] as const satisfies readonly AuditSurface[];

export type AuditSelection = {
  /** Surfaces whose routes are registered (and whose servers boot in CI). */
  readonly surfaces: readonly AuditSurface[];
  /** Only the `@golden` routes. */
  readonly goldenOnly: boolean;
  /** Playwright projects to run; empty means every project. */
  readonly projects: readonly string[];
};

type Environment = Readonly<Record<string, string | undefined>>;

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

/**
 * Narrows the audit for a pull request. With nothing set the audit is the
 * complete matrix, so the nightly and a local `test:e2e` are unaffected.
 *
 * - `SCOUT_DESIGN_AUDIT_SURFACES` takes a comma-separated list of surfaces
 *   and registers only their routes, and `scripts/run-ci.ts` boots only their servers.
 * - `SCOUT_DESIGN_AUDIT_GOLDEN_ONLY=true` keeps only the `@golden` routes.
 * - `SCOUT_DESIGN_AUDIT_PROJECTS` takes a comma-separated list of Playwright
 *   project names and runs only those.
 */
export function parseAuditSelection(environment: Environment): AuditSelection {
  const requested = list(environment["SCOUT_DESIGN_AUDIT_SURFACES"]);
  const surfaces = AUDIT_SURFACES.filter(
    (surface) => requested.length === 0 || requested.includes(surface),
  );
  const unknownSurface = requested.find(
    (name) => !AUDIT_SURFACES.some((surface) => surface === name),
  );
  if (unknownSurface !== undefined) {
    throw new Error(
      `SCOUT_DESIGN_AUDIT_SURFACES must list ${AUDIT_SURFACES.join(", ")}, received ${unknownSurface}`,
    );
  }
  const projects = list(environment["SCOUT_DESIGN_AUDIT_PROJECTS"]);
  const unknownProject = projects.find(
    (name) => !auditProjects.some((project) => project.name === name),
  );
  if (unknownProject !== undefined) {
    throw new Error(
      `SCOUT_DESIGN_AUDIT_PROJECTS must list ${auditProjects.map((project) => project.name).join(", ")}, received ${unknownProject}`,
    );
  }
  const golden = environment["SCOUT_DESIGN_AUDIT_GOLDEN_ONLY"];
  if (golden !== undefined && golden !== "" && golden !== "true") {
    throw new Error(
      `SCOUT_DESIGN_AUDIT_GOLDEN_ONLY must be true when set, received ${golden}`,
    );
  }
  return { surfaces, goldenOnly: golden === "true", projects };
}

export function selectedAuditRoutes(
  routes: readonly AuditRoute[],
  selection: AuditSelection,
): AuditRoute[] {
  return routes.filter(
    (route) =>
      selection.surfaces.includes(route.surface) &&
      (!selection.goldenOnly || route.golden),
  );
}
