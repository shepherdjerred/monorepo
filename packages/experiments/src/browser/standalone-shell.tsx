import {
  consoleRouterLink,
  hubFederatedSearch,
  useConsolePaletteNavigate,
  useHubRailStatus,
} from "@shepherdjerred/console-client";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  createCommandPaletteStore,
  createThemeStore,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import {
  Navigate,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
  useParams,
  type RouterHistory,
} from "@tanstack/react-router";
import { FlaskConicalIcon, PlusIcon } from "lucide-react";
import { useMemo } from "react";
import { z } from "zod";
import { EXPERIMENTS_API_PATH } from "@shepherdjerred/experiments/contract";
import { ExperimentDetailPage } from "./detail-page.tsx";
import { NewExperimentPage } from "./draft-page.tsx";
import { ExperimentsListPage } from "./list-page.tsx";
import { EXPERIMENTS_PATH } from "./presentation.tsx";
import { experimentsListSearch } from "./search.ts";

const DetailParams = z.object({ id: z.string() });
const theme = createThemeStore();
const paletteStore = createCommandPaletteStore();
const PALETTE_LABEL = "Search Experiments and platform";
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

export function StandaloneExperimentsShell(): React.JSX.Element {
  const railStatus = useHubRailStatus();
  const onNavigate = useConsolePaletteNavigate();
  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Experiments",
        items: [
          {
            id: "experiments:list",
            label: "All experiments",
            detail: EXPERIMENTS_PATH,
            icon: FlaskConicalIcon,
            href: EXPERIMENTS_PATH,
            run: () => {
              onNavigate(EXPERIMENTS_PATH);
            },
          },
          {
            id: "experiments:new",
            label: "New experiment",
            detail: "/experiments/new",
            icon: PlusIcon,
            href: "/experiments/new",
            run: () => {
              onNavigate("/experiments/new");
            },
          },
        ],
      },
    ],
    [onNavigate],
  );
  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="experiments"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onNavigate={onNavigate}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={{ label: "Experiments", mark: "Ex" }}
        currentAppId="experiments"
        apps={CONSOLE_LINKS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        navLabel="Experiments navigation"
        theme={theme}
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={experimentsNav}
      >
        <Outlet />
      </ConsoleShell>
    </>
  );
}

const rootRoute = createRootRoute({ component: StandaloneExperimentsShell });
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
    const params: unknown = useParams({ strict: false });
    const { id } = DetailParams.parse(params);
    return <ExperimentDetailPage api={EXPERIMENTS_API_PATH} id={id} />;
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  listRoute,
  newRoute,
  detailRoute,
]);

export function createStandaloneExperimentsRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
  });
}
