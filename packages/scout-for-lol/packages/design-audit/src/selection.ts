import type { AuditRoute, AuditSurface } from "#src/app-routes.ts";
import { auditProjects } from "#src/matrix.ts";

/** Every surface whose routes the audit can register, in boot order. */
export const AUDIT_SURFACES = [
  "public",
  "docs",
  "app",
] as const satisfies readonly AuditSurface[];

export type AuditSelection = {
  /** Surfaces whose routes are registered. */
  readonly surfaces: readonly AuditSurface[];
  /** Only the `@golden` routes. */
  readonly goldenOnly: boolean;
  /** Playwright projects to run; empty means every project. */
  readonly projects: readonly string[];
};

type Environment = Readonly<Record<string, string | undefined>>;

const SURFACE_WORKSPACES = {
  public: "@scout-for-lol/frontend",
  docs: "@scout-for-lol/docs-site",
  app: "@scout-for-lol/app",
} satisfies Record<AuditSurface, string>;

/** Every surface needs the session backend, including both Astro proxies. */
export function auditPreparation(surfaces: readonly AuditSurface[]) {
  const servers = [
    ...surfaces.map((surface) => SURFACE_WORKSPACES[surface]),
    "@scout-for-lol/backend",
  ];
  return {
    install: [
      "@shepherdjerred/monorepo",
      "@shepherdjerred/root-scripts",
      "@scout-for-lol/design-audit",
      ...servers,
      "scout-for-lol",
    ],
    prerequisites: servers.map((name) => `${name}^...`),
  };
}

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
 *   and registers only their routes.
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

/** Public goldens read anonymous session state and share no signed-in fixture. */
export function auditCiWorkerArgs(
  selection: AuditSelection,
  shardCount: number,
  environment: Environment,
): string[] {
  const updates = environment["SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS"] ?? "";
  if (updates !== "" || environment["CI"] !== "true") return [];
  const { surfaces, goldenOnly, projects } = selection;
  return shardCount === 1 &&
    goldenOnly &&
    surfaces.length === 1 &&
    surfaces[0] === "public" &&
    projects.length === 2 &&
    projects.includes("chromium-desktop") &&
    projects.includes("chromium-mobile")
    ? ["--workers=2"]
    : [];
}

const CI_APP_PORT = "5180";
export const CI_APP_ORIGIN = `http://localhost:${CI_APP_PORT}`;

/** Astro's `/trpc` proxy always targets the app port. */
export function auditCiBackendArgs(
  surfaces: readonly AuditSurface[],
): string[] {
  const startApp = surfaces.includes("app");
  return [
    "--backend-port",
    startApp ? "3000" : CI_APP_PORT,
    "--no-discord-gateway",
    // The dev launcher reserves a distinct SPA port even with the SPA disabled.
    "--web-port",
    startApp ? CI_APP_PORT : "5181",
    ...(startApp ? [] : ["--no-web"]),
  ];
}
