import { describe, expect, test } from "vitest";
import {
  collect,
  compare,
  consoleServerDeviationsFor,
  deviationsFor,
  errorBoundaryDeviationsFor,
  renderTable,
} from "./check-console-stack.ts";
import {
  ALLOWLIST,
  CATALOG_PENDING,
  CONSOLES,
  REQUIRED,
  type AllowlistEntry,
  type ConsoleDefinition,
  type Deviation,
} from "./console-stack-rules.ts";

const ROOT = new URL("../..", import.meta.url).pathname;

const catalog = new Map([
  ["react", "19.3.1"],
  ["zod", "^4.4.3"],
  ["hono", "^4.12.18"],
]);

const typescriptConsole: ConsoleDefinition = {
  id: "demo",
  label: "Demo",
  directory: "packages/demo",
  kind: "typescript",
};

function packageWith(
  dependencies: Record<string, string>,
): Parameters<typeof deviationsFor>[1] {
  return { name: "@demo/demo", dependencies };
}

/** A package that satisfies every requirement of its kind, all from the catalog. */
function standardPackage(
  kind: ConsoleDefinition["kind"],
): Record<string, string> {
  return Object.fromEntries(
    REQUIRED[kind].map((library) => [library, "catalog:"]),
  );
}

describe("deviationsFor", () => {
  test("a console on the standard has no deviations", () => {
    expect(
      deviationsFor(
        typescriptConsole,
        packageWith(standardPackage("typescript")),
        catalog,
      ),
    ).toEqual([]);
  });

  test("reports each missing required library", () => {
    const deps = standardPackage("typescript");
    delete deps["@tanstack/react-router"];
    delete deps["prisma"];
    const keys = deviationsFor(typescriptConsole, packageWith(deps), catalog)
      .filter((item) => item.kind === "missing")
      .map((item) => item.library);
    expect(keys.toSorted()).toEqual(["@tanstack/react-router", "prisma"]);
  });

  test("reports banned alternatives, including whole scopes", () => {
    const deps = {
      ...standardPackage("typescript"),
      "react-router": "8.4.0",
      axios: "^1.0.0",
      "@radix-ui/react-dialog": "^1.0.0",
      dayjs: "^1.0.0",
      "@tailwindcss/vite": "^4.0.0",
    };
    const banned = deviationsFor(typescriptConsole, packageWith(deps), catalog)
      .filter((item) => item.kind === "banned")
      .map((item) => item.library);
    expect(banned.toSorted()).toEqual([
      "@radix-ui/react-dialog",
      "@tailwindcss/vite",
      "axios",
      "dayjs",
      "react-router",
    ]);
  });

  test("reports a catalogued library declared with its own version", () => {
    const deps = { ...standardPackage("typescript"), zod: "^4.4.3" };
    const found = deviationsFor(typescriptConsole, packageWith(deps), catalog);
    expect(found).toEqual([
      expect.objectContaining({ kind: "uncatalogued", library: "zod" }),
    ]);
  });

  test("a shared kit stands in for the libraries it provides", () => {
    const provided = new Set([
      "hono",
      "@hono/bun",
      "@trpc/server",
      "@trpc/client",
      "@trpc/tanstack-react-query",
      "@tanstack/react-query",
      "@tanstack/react-router",
    ]);
    const deps = Object.fromEntries(
      Object.entries(standardPackage("typescript")).filter(
        ([library]) => !provided.has(library),
      ),
    );
    expect(
      deviationsFor(
        typescriptConsole,
        packageWith({
          ...deps,
          "@shepherdjerred/console-server": "workspace:*",
          "@shepherdjerred/console-client": "workspace:*",
        }),
        catalog,
      ),
    ).toEqual([]);
  });

  test("workspace packages are not catalogued", () => {
    const deps = {
      ...standardPackage("typescript"),
      react: "workspace:*",
    };
    expect(
      deviationsFor(typescriptConsole, packageWith(deps), catalog),
    ).toEqual([]);
  });

  test("a Rust console needs no server stack but may not carry one", () => {
    const rust: ConsoleDefinition = {
      ...typescriptConsole,
      kind: "rust-client",
    };
    expect(
      deviationsFor(rust, packageWith(standardPackage("rust-client")), catalog),
    ).toEqual([]);
    const withHono = deviationsFor(
      rust,
      packageWith({ ...standardPackage("rust-client"), hono: "catalog:" }),
      catalog,
    );
    expect(withHono).toEqual([
      expect.objectContaining({ kind: "banned", library: "hono" }),
    ]);
  });
});

describe("compare", () => {
  const deviation: Deviation = {
    app: "demo",
    kind: "banned",
    library: "react-router",
    rule: "use TanStack Router, not react-router",
  };
  const entry: AllowlistEntry = {
    app: "demo",
    kind: "banned",
    library: "react-router",
    reason: "until the router PR",
  };

  test("an allowlisted deviation passes", () => {
    const report = compare([deviation], [entry], ["demo"]);
    expect(report.unlisted).toEqual([]);
    expect(report.stale).toEqual([]);
    expect(report.malformed).toEqual([]);
  });

  test("a deviation without an entry fails", () => {
    expect(compare([deviation], [], ["demo"]).unlisted).toEqual([deviation]);
  });

  // The list only shrinks: fixing a deviation without deleting its entry fails.
  test("an entry whose deviation disappeared is stale", () => {
    expect(compare([], [entry], ["demo"]).stale).toEqual([entry]);
  });

  test("rejects unknown apps, empty reasons and duplicates", () => {
    const report = compare(
      [],
      [{ ...entry, app: "ghost" }, { ...entry, reason: " " }, entry, entry],
      ["demo"],
    );
    expect(report.malformed).toEqual([
      'ghost:banned:react-router: unknown app "ghost"',
      "demo:banned:react-router: missing reason",
      "demo:banned:react-router: duplicate",
      "demo:banned:react-router: duplicate",
    ]);
  });
});

describe("renderTable", () => {
  test("lists each deviation with its reason and marks clean apps", () => {
    const definitions = [
      typescriptConsole,
      { ...typescriptConsole, id: "clean", label: "Clean" },
    ];
    const table = renderTable(
      [
        {
          app: "demo",
          kind: "banned",
          library: "react-router",
          rule: "x",
        },
      ],
      [
        {
          app: "demo",
          kind: "banned",
          library: "react-router",
          reason: "until the router PR",
        },
      ],
      definitions,
    );
    expect(table).toContain("Demo");
    expect(table).toContain("react-router");
    expect(table).toContain("until the router PR");
    expect(table).toMatch(/Clean\s+-\s+-\s+on the standard/);
  });
});

describe("errorBoundaryDeviationsFor", () => {
  test("passes when an operator console wires ConsoleRouteError on createRouter", () => {
    const deviations = errorBoundaryDeviationsFor(typescriptConsole, [
      {
        path: "packages/demo/src/client/router.tsx",
        content: `
          import { ConsoleRouteError } from "@shepherdjerred/console-client";
          import { createRouter } from "@tanstack/react-router";
          export const router = createRouter({
            routeTree,
            defaultErrorComponent: ConsoleRouteError,
          });
        `,
      },
    ]);
    expect(deviations).toEqual([]);
  });

  test("fails when a console omits ConsoleErrorBoundary and defaultErrorComponent", () => {
    const deviations = errorBoundaryDeviationsFor(typescriptConsole, [
      {
        path: "packages/demo/src/client/router.tsx",
        content: `
          import { createRouter } from "@tanstack/react-router";
          export const router = createRouter({ routeTree });
        `,
      },
    ]);
    expect(deviations).toEqual([
      expect.objectContaining({
        app: "demo",
        kind: "missing",
        library: "ConsoleErrorBoundary",
      }),
    ]);
    expect(deviations[0]?.rule).toContain("ConsoleRouteError");
    expect(deviations[0]?.rule).toContain("defaultErrorComponent");
  });

  test("fails when createRouter sets a custom defaultErrorComponent without wiring ConsoleErrorBoundary", () => {
    const deviations = errorBoundaryDeviationsFor(typescriptConsole, [
      {
        path: "packages/demo/src/client/router.tsx",
        content: `
          import { createRouter } from "@tanstack/react-router";
          export const router = createRouter({
            routeTree,
            defaultErrorComponent: CustomError,
          });
        `,
      },
    ]);
    expect(deviations).toEqual([
      expect.objectContaining({
        app: "demo",
        kind: "missing",
        library: "ConsoleErrorBoundary",
      }),
    ]);
  });

  test("skips shared-ui packages", () => {
    expect(
      errorBoundaryDeviationsFor(
        { ...typescriptConsole, kind: "shared-ui" },
        [],
      ),
    ).toEqual([]);
  });
});

describe("consoleServerDeviationsFor", () => {
  const withKit = packageWith({
    ...standardPackage("typescript"),
    "@shepherdjerred/console-server": "workspace:*",
  });

  test("passes when a TypeScript console declares @shepherdjerred/console-server and calls createConsoleServer()", () => {
    expect(
      consoleServerDeviationsFor(typescriptConsole, withKit, [
        {
          path: "packages/demo/src/server/app.ts",
          content: `
            import { createConsoleServer } from "@shepherdjerred/console-server";
            export const server = createConsoleServer<AppRouter, { principal: Principal }>({
              name: "demo",
              port: 7000,
            });
          `,
        },
      ]),
    ).toEqual([]);
  });

  test("fails when a TypeScript console omits @shepherdjerred/console-server and hand-rolls Hono", () => {
    const deviations = consoleServerDeviationsFor(
      typescriptConsole,
      packageWith(standardPackage("typescript")),
      [
        {
          path: "packages/demo/src/server/app.ts",
          content: `
            import { Hono } from "hono";
            export const app = new Hono();
          `,
        },
      ],
    );
    expect(deviations).toEqual([
      expect.objectContaining({
        app: "demo",
        kind: "missing",
        library: "@shepherdjerred/console-server",
      }),
      expect.objectContaining({
        app: "demo",
        kind: "missing",
        library: "createConsoleServer",
      }),
    ]);
  });

  test("fails when a TypeScript console depends on console-server only in tests or without calling createConsoleServer()", () => {
    const deviations = consoleServerDeviationsFor(typescriptConsole, withKit, [
      {
        path: "packages/demo/src/server/app.ts",
        content: `
          import { Hono } from "hono";
          export const app = new Hono();
        `,
      },
      {
        path: "packages/demo/src/server/app.test.ts",
        content: `
          import { createConsoleServer } from "@shepherdjerred/console-server";
          createConsoleServer({ name: "demo", port: 0 });
        `,
      },
    ]);
    expect(deviations).toEqual([
      expect.objectContaining({
        app: "demo",
        kind: "missing",
        library: "createConsoleServer",
      }),
    ]);
  });

  test("skips rust-client and shared-ui consoles and bans console-server on rust-client", () => {
    const rust: ConsoleDefinition = {
      ...typescriptConsole,
      kind: "rust-client",
    };
    const sharedUi: ConsoleDefinition = {
      ...typescriptConsole,
      kind: "shared-ui",
    };
    expect(
      consoleServerDeviationsFor(
        rust,
        packageWith(standardPackage("rust-client")),
        [],
      ),
    ).toEqual([]);
    expect(
      consoleServerDeviationsFor(
        sharedUi,
        packageWith(standardPackage("shared-ui")),
        [],
      ),
    ).toEqual([]);
    expect(
      deviationsFor(
        rust,
        packageWith({
          ...standardPackage("rust-client"),
          "@shepherdjerred/console-server": "workspace:*",
        }),
        catalog,
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "banned",
        library: "@shepherdjerred/console-server",
      }),
    ]);
  });

  test("enforces shrink-only allowlist by rejecting stale createConsoleServer entries", () => {
    const staleEntry: AllowlistEntry = {
      app: "demo",
      kind: "missing",
      library: "createConsoleServer",
      reason: "until demo adopts createConsoleServer",
    };
    const report = compare([], [staleEntry], ["demo"]);
    expect(report.stale).toEqual([staleEntry]);
  });
});

describe("the repository", () => {
  test("matches the allowlist exactly", async () => {
    const { deviations, problems } = await collect(ROOT);
    const report = compare(
      deviations,
      ALLOWLIST,
      CONSOLES.map((definition) => definition.id),
    );
    expect(problems).toEqual([]);
    expect(report.malformed).toEqual([]);
    expect(report.unlisted).toEqual([]);
    expect(report.stale).toEqual([]);
  });

  test("every required library is catalogued or pending, never both", async () => {
    const { problems } = await collect(ROOT);
    expect(problems).toEqual([]);
    for (const library of CATALOG_PENDING) {
      expect(Object.values(REQUIRED).flat()).toContain(library);
    }
  });

  test("covers every console and console-ui with unique ids and existing package directories", async () => {
    expect(CONSOLES.length).toBeGreaterThan(0);
    const ids = CONSOLES.map((definition) => definition.id);
    const dirs = CONSOLES.map((definition) => definition.directory);
    expect(new Set(ids).size).toBe(CONSOLES.length);
    expect(new Set(dirs).size).toBe(CONSOLES.length);
    for (const definition of CONSOLES) {
      expect(
        await Bun.file(`${ROOT}/${definition.directory}/package.json`).exists(),
        definition.id,
      ).toBe(true);
      if (definition.kind === "rust-client") {
        expect(
          await Bun.file(`${ROOT}/${definition.directory}/Cargo.toml`).exists(),
          definition.id,
        ).toBe(true);
      }
    }
    expect(ids).toContain("hub");
    expect(ids).toContain("console-ui");
    expect(ids).toContain("delivery");
    expect(ids).toContain("tracker");
    expect(ids).toContain("artifacts");
    expect(ids).toContain("charts");
    expect(ids).toContain("ci-cache");
  });
});
