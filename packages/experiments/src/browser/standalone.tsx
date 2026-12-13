import "@shepherdjerred/console-ui/styles/index.css";
import { consoleRouterLink } from "@shepherdjerred/console-client";
import {
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  createThemeStore,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Navigate,
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
  useParams,
} from "@tanstack/react-router";
import { FlaskConicalIcon } from "lucide-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";
import { z } from "zod";

import { EXPERIMENTS_API_PATH } from "@shepherdjerred/experiments/contract";
import { ExperimentDetailPage } from "./detail-page.tsx";
import { NewExperimentPage } from "./draft-page.tsx";
import { ExperimentsListPage } from "./list-page.tsx";
import { EXPERIMENTS_PATH } from "./presentation.tsx";
import { experimentsListSearch } from "./search.ts";

initConsoleBrowserErrors({
  service: "experiments",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const DetailParams = z.object({ id: z.string() });
const theme = createThemeStore();
const queryClient = new QueryClient();
const sidebarLink = consoleRouterLink();

function experimentsNav(onNavigate?: () => void) {
  return (
    <SidebarGroup label="Ops">
      <SidebarItem
        href={EXPERIMENTS_PATH}
        label="Experiments"
        icon={FlaskConicalIcon}
        current
        renderLink={(props) =>
          sidebarLink({
            ...props,
            ...(onNavigate === undefined ? {} : { onClick: onNavigate }),
          })
        }
      />
    </SidebarGroup>
  );
}

function StandaloneExperiments() {
  return (
    <ConsoleShell
      app={{ label: "Experiments", mark: "E" }}
      apps={CONSOLE_LINKS}
      navLabel="Experiments navigation"
      theme={theme}
      nav={experimentsNav}
    >
      <Outlet />
    </ConsoleShell>
  );
}

const rootRoute = createRootRoute({ component: StandaloneExperiments });
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => <Navigate to={EXPERIMENTS_PATH} replace />,
});
const listRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/experiments",
  validateSearch: experimentsListSearch,
  component: () => <ExperimentsListPage api={EXPERIMENTS_API_PATH} />,
});
const newRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/experiments/new",
  component: () => <NewExperimentPage api={EXPERIMENTS_API_PATH} />,
});
const detailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/experiments/$id",
  component: function DetailRoute() {
    // Not registered globally, so the params are parsed here, typed.
    const params: unknown = useParams({ strict: false });
    const { id } = DetailParams.parse(params);
    return <ExperimentDetailPage api={EXPERIMENTS_API_PATH} id={id} />;
  },
});

const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    listRoute,
    newRoute,
    detailRoute,
  ]),
  // Plain text both ways, as in the other consoles.
  parseSearch: parseSearchWith((value) => value),
  stringifySearch: stringifySearchWith(JSON.stringify),
});

const element = document.querySelector("#root");
if (element === null) throw new Error("Missing Experiments root");
createRoot(element, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
