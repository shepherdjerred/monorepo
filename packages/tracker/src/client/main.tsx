import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  Link,
  Navigate,
  RouterProvider,
  createBrowserRouter,
  useParams,
} from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { Shell } from "#client/shell/app.tsx";
import { queryClient } from "#client/data/api.ts";
import { drafts } from "#client/data/drafts.ts";
import { listRestore } from "#client/data/list-restore.ts";
import { IssueView } from "#client/issues/issue-view.tsx";
import { IssueDetail } from "#client/issues/issue-detail.tsx";
import { Actors } from "#client/pages/actors.tsx";
import { GlobalActivity } from "#client/pages/activity-page.tsx";
import { Projects } from "#client/pages/projects.tsx";
import { Forum } from "#client/forum/forum.tsx";
import { ForumThreadPage } from "#client/forum/forum-thread.tsx";
import { State } from "@shepherdjerred/console-ui";
import { SettingsSkeleton } from "#client/ui/skeleton.tsx";
import { useShell } from "#client/shell/shell-context.ts";
import { viewHandle } from "#client/shell/route.ts";
import "./styles.css";

const Settings = queryComponent(
  "tracker:settings",
  async () => {
    const module = await import("#client/pages/settings.tsx");
    return { default: module.Settings };
  },
  () => <SettingsSkeleton />,
);

function Home() {
  return (
    <Navigate
      replace
      to={
        localStorage.getItem("tracker.view") === "board" ? "/board" : "/issues"
      }
    />
  );
}
function IssuePage() {
  const { bootstrap } = useShell();
  const identifier = useParams()["identifier"];
  if (identifier === undefined) {
    throw new Error("The issue route requires an identifier");
  }
  return <IssueDetail identifier={identifier} bootstrap={bootstrap} />;
}
function SettingsPage() {
  const { bootstrap, teamKey } = useShell();
  return <Settings bootstrap={bootstrap} teamKey={teamKey} />;
}
function NotFound() {
  return (
    <State kind="empty" action={<Link to="/issues">Back to issues</Link>}>
      Nothing lives at this address.
    </State>
  );
}

const router = createBrowserRouter([
  {
    path: "/",
    element: <Shell />,
    children: [
      { index: true, element: <Home />, handle: viewHandle("home") },
      { path: "issues", element: <IssueView />, handle: viewHandle("issues") },
      {
        path: "issues/:identifier",
        element: <IssuePage />,
        handle: viewHandle("issue"),
      },
      { path: "board", element: <IssueView />, handle: viewHandle("board") },
      { path: "forum", element: <Forum />, handle: viewHandle("forum") },
      {
        path: "forum/:identifier",
        element: <ForumThreadPage />,
        handle: viewHandle("forum-thread"),
      },
      {
        path: "projects",
        element: <Projects />,
        handle: viewHandle("projects"),
      },
      {
        path: "projects/:slug",
        element: <IssueView />,
        handle: viewHandle("project"),
      },
      { path: "actors", element: <Actors />, handle: viewHandle("actors") },
      { path: "actors/:key", element: <Actors />, handle: viewHandle("actor") },
      {
        path: "activity",
        element: <GlobalActivity />,
        handle: viewHandle("activity"),
      },
      {
        path: "settings",
        element: <SettingsPage />,
        handle: viewHandle("settings"),
      },
      { path: "*", element: <NotFound />, handle: viewHandle("not-found") },
    ],
  },
]);

// The router calls a tab's first history entry "default" every time a
// document loads. Arriving by an address or a link is a new visit to it, not
// a return, so a list must not resume where an earlier visit left off.
if (
  performance
    .getEntriesByType("navigation")
    .some(
      (entry) =>
        entry instanceof PerformanceNavigationTiming &&
        entry.type === "navigate",
    )
) {
  listRestore.forget("default");
}

// Closing the tab would lose unsent text, so the browser asks first.
globalThis.addEventListener("beforeunload", (event) => {
  if (drafts.dirty()) {
    event.preventDefault();
  }
});

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing application root");
}
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
