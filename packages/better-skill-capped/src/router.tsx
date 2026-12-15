import { createRouter } from "@tanstack/react-router";
import * as Sentry from "@sentry/react";
import { rootRoute } from "./routes/root.tsx";
import { searchRoute } from "./routes/search.tsx";
import { courseRoute } from "./routes/course.tsx";

const routeTree = rootRoute.addChildren([searchRoute, courseRoute]);

export const router = createRouter({
  routeTree,
  scrollRestoration: true,
  defaultOnCatch: (error) => {
    Sentry.captureException(error);
  },
});
