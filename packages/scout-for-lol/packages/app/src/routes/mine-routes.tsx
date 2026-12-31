import type { RouteObject } from "react-router";
import { RouteErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import {
  myCompetitionsLoader,
  myReportsLoader,
} from "#src/lib/routes/mine-loaders.ts";
import {
  ManageServers,
  MyCompetitions,
  MyReports,
} from "#src/routes/lazy-routes.ts";

/** The pages about all of your servers at once. */
export const mineRoutes: RouteObject[] = [
  { path: "manage", element: <ManageServers /> },
  {
    path: "competitions",
    element: <MyCompetitions />,
    loader: myCompetitionsLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "reports",
    element: <MyReports />,
    loader: myReportsLoader,
    errorElement: <RouteErrorPanel />,
  },
];
