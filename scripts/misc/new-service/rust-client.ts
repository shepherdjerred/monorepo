import type { ResolvedServiceScaffoldSpec } from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import { consoleIndexHtml } from "../new-service-console.ts";
import {
  browserErrorsInitBlock,
  CONFORMANCE_TEST,
  EMPTY_CONFORMANCE_ALLOWLIST,
} from "./console-client.ts";
import type { ErrorsProjectSeedInfo } from "./k8s.ts";
import { escapeReactSsrText } from "./registration-helpers.ts";

const OXLINT_CONFIG = `import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["dist/**", "target/**"],
});
`;

/** Client entrypoint for `--kind console --runtime rust`. */
function rustMainSource(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): string {
  const { importLine, initBlock } = browserErrorsInitBlock(
    options,
    errorsProject,
  );
  return `import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
${importLine}import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { createAppRouter } from "./routes.tsx";
import "@shepherdjerred/console-ui/styles/index.css";

${initBlock}const queryClient = createConsoleQueryClient();
const router = createAppRouter();

const root = document.querySelector("#root");
if (root === null) throw new Error("${options.name} page is missing #root");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
`;
}

/** Vite + React + TanStack Router + `console-ui` client for `--kind console --runtime rust`. */
export function rustConsoleClientFiles(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): Readonly<Record<string, string>> {
  const { name, title, port } = options;
  const mark = title.slice(0, 1).toUpperCase();
  const base = `packages/${name}`;
  const serverPort = port ?? 7400;
  return {
    [`${base}/oxlint.config.ts`]: OXLINT_CONFIG,
    [`${base}/tsconfig.json`]: `${JSON.stringify(
      {
        extends: "../../tsconfig.base.json",
        compilerOptions: {
          lib: ["ESNext", "DOM", "DOM.Iterable"],
          types: ["bun", "vite/client"],
          jsx: "react-jsx",
          noEmit: true,
        },
        include: [
          "client",
          "oxlint.config.ts",
          "vite.config.ts",
          "vitest.browser.config.ts",
        ],
      },
      undefined,
      2,
    )}\n`,
    [`${base}/vite.config.ts`]: `import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: true },
  server: {
    host: "127.0.0.1",
    port: ${String(serverPort + 1)},
    strictPort: true,
    proxy: {
      "/healthz": "http://127.0.0.1:${String(serverPort)}",
      "/readyz": "http://127.0.0.1:${String(serverPort)}",
      "/metrics": "http://127.0.0.1:${String(serverPort)}",
    },
  },
});
`,
    [`${base}/vitest.browser.config.ts`]: `import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };
import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";

export default browserTestConfig(packageJson.name, playwright());
`,
    [`${base}/index.html`]: consoleIndexHtml(title, "/client/main.tsx"),
    [`${base}/client/main.tsx`]: rustMainSource(options, errorsProject),
    [`${base}/client/routes.tsx`]: `import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
  type RouterHistory,
} from "@tanstack/react-router";
import { HouseIcon } from "lucide-react";
import {
  focusOnNavigate,
  routerHrefLink,
  useHubHiddenConsoles,
} from "@shepherdjerred/console-client";
import {
  CommandPalette,
  CommandPaletteCommands,
  ConsoleShell,
  HeaderBar,
  Section,
  SidebarGroup,
  SidebarItem,
  State,
  createCommandPaletteStore,
  createRecentCommands,
  createThemeStore,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";

const theme = createThemeStore();
const paletteStore = createCommandPaletteStore();
const recentCommands = createRecentCommands("${name}:recent-commands");

function Shell(): React.JSX.Element {
  const navigate = useNavigate();
  useHubHiddenConsoles();
  const apps = CONSOLE_LINKS.map((link) => ({
    ...link,
    current: link.id === "${name}",
  }));
  return (
    <ConsoleShell
      app={{ label: ${JSON.stringify(title)}, mark: ${JSON.stringify(mark)} }}
      apps={apps}
      theme={theme}
      palette={{ store: paletteStore, label: "Open command palette" }}
      nav={(close) => (
        <SidebarGroup label="Overview">
          <SidebarItem
            href="/"
            label="Home"
            icon={HouseIcon}
            current
            renderLink={routerHrefLink(close)}
          />
        </SidebarGroup>
      )}
    >
      <Outlet />
      <CommandPalette
        store={paletteStore}
        label={${JSON.stringify(`Search ${title}`)}}
        placeholder="Jump to a page…"
      >
        <CommandPaletteCommands
          store={paletteStore}
          recent={recentCommands}
          commands={[
            {
              id: "home",
              group: ${JSON.stringify(title)},
              label: "Home",
              keywords: ["overview", "${name}"],
              run: () => {
                void navigate({ to: "/" });
              },
            },
          ]}
        />
      </CommandPalette>
    </ConsoleShell>
  );
}

function Home(): React.JSX.Element {
  return (
    <main id="main">
      <title>{${JSON.stringify(title)}}</title>
      <HeaderBar title={${JSON.stringify(title)}} />
      <Section title="Overview">
        <State kind="empty">{${JSON.stringify(`${title} Rust console is ready.`)}}</State>
      </Section>
    </main>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: Home,
});
const routeTree = rootRoute.addChildren([homeRoute]);

export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
`,
    [`${base}/client/routes.test.tsx`]: `import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { createAppRouter } from "./routes.tsx";

test("renders ConsoleShell and page header", async () => {
  const queryClient = createConsoleQueryClient();
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  const html = renderToString(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  expect(html).toContain("ui-shell");
  expect(html).toContain("ui-header");
  expect(html).toContain(${JSON.stringify(escapeReactSsrText(title))});
});
`,
    [`${base}/client/routes.browser.test.tsx`]: `import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import "@shepherdjerred/console-ui/styles/index.css";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { createAppRouter } from "./routes.tsx";

test.each(THEMES)("renders ${name} without axe violations in %s mode", async (theme) => {
  setTheme(theme);
  await setViewport(VIEWPORTS.desktop);
  const queryClient = createConsoleQueryClient();
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await expect.element(screen.getByText(${JSON.stringify(title)})).toBeVisible();
  expectNoHorizontalOverflow();
  await expectNoAxeViolations();
});
`,
    [`${base}/client/conformance.test.ts`]: CONFORMANCE_TEST,
    [`${base}/client/conformance-allowlist.json`]: EMPTY_CONFORMANCE_ALLOWLIST,
  };
}
