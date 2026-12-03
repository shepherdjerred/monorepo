import { HeaderBar, State, type ThemeStore } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { Link, Route, Routes } from "react-router";
import { fetchOverview, fetchProjects, queryKeys } from "./api.ts";
import { IssueDetailPage } from "./issue-detail-page.tsx";
import { IssuesPage } from "./issues-page.tsx";
import { OverviewPage } from "./overview-page.tsx";
import { ErrorsPalette } from "./palette.tsx";
import { ProjectsPage } from "./projects-page.tsx";
import { ReleasesPage } from "./releases-page.tsx";
import { ErrorsShell } from "./shell.tsx";
import { themeStore as defaultThemeStore } from "./theme.ts";

function NotFoundPage(): React.JSX.Element {
  return (
    <main id="main">
      <title>Not found · Errors</title>
      <HeaderBar title="Page not found" />
      <State kind="empty">
        This page does not exist. <Link to="/">Return to Overview</Link>.
      </State>
    </main>
  );
}

export function App({
  store = defaultThemeStore,
}: {
  readonly store?: ThemeStore | undefined;
}): React.JSX.Element {
  const overviewQuery = useQuery({
    queryKey: queryKeys.overview,
    queryFn: ({ signal }) => fetchOverview(signal),
  });

  const projectsQuery = useQuery({
    queryKey: queryKeys.projects,
    queryFn: ({ signal }) => fetchProjects(signal),
  });

  const overview = Loaded.getOrElse(Loaded.fromQuery(overviewQuery), undefined);
  const projects = Loaded.getOrElse(
    Loaded.fromQuery(projectsQuery),
    overview?.projects ?? [],
  );

  return (
    <>
      <ErrorsPalette projects={projects} store={store} />
      <ErrorsShell
        theme={store}
        projects={projects}
        totalUnresolved={overview?.totalUnresolved}
        totalRegressed={overview?.totalRegressed}
      >
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/issues" element={<IssuesPage />} />
          <Route path="/issues/:id" element={<IssueDetailPage />} />
          <Route
            path="/issues/:id/events/:eventId"
            element={<IssueDetailPage />}
          />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:slug" element={<IssuesPage />} />
          <Route path="/releases" element={<ReleasesPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </ErrorsShell>
    </>
  );
}
