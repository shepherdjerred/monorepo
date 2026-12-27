import {
  TAILNET_DOMAIN,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import type { ErrorsProjectSeedInfo } from "./k8s.ts";
import { escapeReactSsrText } from "./registration-helpers.ts";

/** Client templates for a Bun console (`--kind console --runtime bun`). */

export const CONFORMANCE_TEST = `import { expect, test } from "vitest";
import { conformanceProblems } from "@shepherdjerred/console-ui/testing";

test("follows the console-ui vocabulary", async () => {
  expect(await conformanceProblems(import.meta.dirname)).toEqual([]);
});
`;

export const EMPTY_CONFORMANCE_ALLOWLIST = "[]\n";

export function consoleTrpcSource({
  name,
}: ResolvedServiceScaffoldSpec): string {
  return `import { createConsoleTRPCReact } from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/${name}/router.ts";

export const { TRPCProvider, useTRPC } = createConsoleTRPCReact<AppRouter>();
`;
}

export function browserErrorsInitBlock(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): { readonly importLine: string; readonly initBlock: string } {
  if (!options.errors) return { importLine: "", initBlock: "" };
  const host = options.host ?? options.name;
  const dsnExpr =
    errorsProject === undefined
      ? 'String(import.meta.env["VITE_ERRORS_DSN"] ?? "")'
      : JSON.stringify(
          `https://${errorsProject.publicKey}@logging.sjer.red/${String(errorsProject.id)}`,
        );
  return {
    importLine:
      'import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";\n',
    initBlock: `initStaticBrowserErrors({
  dsn: ${dsnExpr},
  service: ${JSON.stringify(options.name)},
  hostname: location.hostname,
  allowedHosts: [${JSON.stringify(`${host}.${TAILNET_DOMAIN}`)}],
  production: String(import.meta.env["PROD"]) === "true",
  release: import.meta.env["VITE_RELEASE"],
});\n\n`,
  };
}

export function consoleMainSource(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): string {
  const { name } = options;
  const { importLine, initBlock } = browserErrorsInitBlock(
    options,
    errorsProject,
  );
  return `import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
${importLine}import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/${name}/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";

${initBlock}const queryClient = createConsoleQueryClient();
const trpcClient = createConsoleTRPCClient<AppRouter>({ url: "/trpc" });
const router = createAppRouter();

const root = document.querySelector("#root");
if (root === null) throw new Error("${name} page is missing #root");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
`;
}

export function consoleRoutesSource(
  options: ResolvedServiceScaffoldSpec,
): string {
  const { name, title } = options;
  const mark = title.slice(0, 1).toUpperCase();
  return `import { useQuery } from "@tanstack/react-query";
import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
  type RouterHistory,
} from "@tanstack/react-router";
import { HouseIcon } from "lucide-react";
import { z } from "zod";
import {
  focusOnNavigate,
  routerHrefLink,
  useHubHiddenConsoles,
  useRouteSearch,
  zodSearch,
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
import { useTRPC } from "./trpc.ts";

const theme = createThemeStore();
const paletteStore = createCommandPaletteStore();
const recentCommands = createRecentCommands("${name}:recent-commands");
const homeSearch = zodSearch(
  z.object({ subject: z.string().min(1).optional() }),
);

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
        placeholder="Jump to a page or switch console…"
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
  const trpc = useTRPC();
  const { subject } = useRouteSearch(homeSearch);
  const status = useQuery(trpc.status.queryOptions({ subject }));
  return (
    <main id="main">
      <title>{${JSON.stringify(title)}}</title>
      <HeaderBar title={${JSON.stringify(title)}} />
      <Section title="Service status">
        {status.isPending ? (
          <State kind="loading">Loading status…</State>
        ) : (
          <p>{status.data?.message ?? "Ready"}</p>
        )}
      </Section>
    </main>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: homeSearch,
  component: Home,
});

const routeTree = rootRoute.addChildren([homeRoute]);

/** The browser uses its own history; tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
`;
}

export function consoleRoutesTest({
  name,
  title,
}: ResolvedServiceScaffoldSpec): string {
  return `import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/${name}/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

test("renders ConsoleShell and page header at the index route", async () => {
  const queryClient = createConsoleQueryClient();
  const trpcClient = createConsoleTRPCClient<AppRouter>({
    url: "http://localhost/trpc",
  });
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/?subject=ops"] }),
  );
  await router.load();
  const html = renderToString(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
  expect(html).toContain("ui-shell");
  expect(html).toContain("ui-header");
  expect(html).toContain(${JSON.stringify(escapeReactSsrText(title))});
});
`;
}

export function consoleBrowserTest({
  name,
  title,
}: ResolvedServiceScaffoldSpec): string {
  return `import { QueryClientProvider } from "@tanstack/react-query";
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
import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/${name}/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

test.each(THEMES)("renders ${name} without axe violations in %s mode", async (theme) => {
  setTheme(theme);
  await setViewport(VIEWPORTS.desktop);
  const queryClient = createConsoleQueryClient();
  const trpcClient = createConsoleTRPCClient<AppRouter>({
    url: "http://localhost/trpc",
  });
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  const screen = await render(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
  await expect.element(screen.getByText(${JSON.stringify(title)})).toBeVisible();
  expectNoHorizontalOverflow();
  await expectNoAxeViolations();
});
`;
}
