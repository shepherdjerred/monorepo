import { HeaderBar, State, type ThemeStore } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { ErrorsPalette } from "./palette.tsx";
import { ErrorsShell } from "./shell.tsx";
import { useTRPC } from "./trpc.ts";

export function NotFoundPage(): React.JSX.Element {
  return (
    <main id="main">
      <title>Not found · Errors</title>
      <HeaderBar titleId="main-heading" title="Page not found" />
      <State kind="empty">
        This page does not exist.{" "}
        <RouterLink href="/">Return to Overview</RouterLink>.
      </State>
    </main>
  );
}

/** The frame every route renders in: palette, sidebar counts and projects. */
export function App({
  store,
  children,
}: {
  readonly store: ThemeStore;
  readonly children: ReactNode;
}): React.JSX.Element {
  const trpc = useTRPC();
  const overviewQuery = useQuery(trpc.overview.get.queryOptions());
  const projectsQuery = useQuery(trpc.projects.list.queryOptions());

  const overview = Loaded.getOrElse(Loaded.fromQuery(overviewQuery), undefined);
  const projects =
    Loaded.getOrElse(Loaded.fromQuery(projectsQuery), undefined)?.items ??
    overview?.projects ??
    [];

  return (
    <>
      <ErrorsPalette projects={projects} store={store} />
      <ErrorsShell
        theme={store}
        projects={projects}
        totalUnresolved={overview?.totalUnresolved}
        totalRegressed={overview?.totalRegressed}
      >
        {children}
      </ErrorsShell>
    </>
  );
}
