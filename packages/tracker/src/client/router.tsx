import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import {
  ConsoleRouteError,
  focusOnNavigate,
  RouterLink,
} from "@shepherdjerred/console-client";
import { State } from "@shepherdjerred/console-ui";
import {
  createRootRoute,
  createRoute,
  createRouter,
  useParams,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";
import { Shell } from "#client/shell/app.tsx";
import { IssueView } from "#client/issues/issue-view.tsx";
import { IssueDetail } from "#client/issues/issue-detail.tsx";
import { Actors } from "#client/pages/actors.tsx";
import { GlobalActivity } from "#client/pages/activity-page.tsx";
import { Projects } from "#client/pages/projects.tsx";
import { Forum } from "#client/forum/forum.tsx";
import { ForumThreadPage } from "#client/forum/forum-thread.tsx";
import { SettingsSkeleton } from "#client/ui/skeleton.tsx";
import { useShell } from "#client/shell/shell-context.ts";
import { viewData, type View } from "#client/shell/route.ts";
import { feedbackPreferences } from "#client/feedback/preferences.ts";
import { prefersReducedMotion } from "#client/feedback/motion.ts";
import {
  activitySearch,
  actorsSearch,
  forumSearch,
  listSearch,
  parseSearch,
  projectsSearch,
  rootSearch,
  stringifySearch,
} from "#client/routes/search.ts";
import { installViewTransitions } from "#client/routes/view-transitions.ts";
import { Redirect } from "#client/routes/navigation.tsx";

const Settings = queryComponent(
  "tracker:settings",
  async () => {
    const module = await import("#client/pages/settings.tsx");
    return { default: module.Settings };
  },
  () => <SettingsSkeleton />,
);

const IssueParams = z.object({ identifier: z.string() });

function IssuePage() {
  const { bootstrap } = useShell();
  const { identifier } = IssueParams.parse(useParams({ strict: false }));
  return <IssueDetail identifier={identifier} bootstrap={bootstrap} />;
}
function SettingsPage() {
  const { bootstrap, teamKey } = useShell();
  return <Settings bootstrap={bootstrap} teamKey={teamKey} />;
}
function NotFound() {
  return (
    <State
      kind="empty"
      action={<RouterLink href="/issues">Back to issues</RouterLink>}
    >
      Nothing lives at this address.
    </State>
  );
}

// The whole URL space. Every page renders inside the shell, which reads the
// matched route's view; a page's search parameters are validated by its
// route (routes/search.ts) and its path parameters where it reads them.
const rootRoute = createRootRoute({
  component: Shell,
  validateSearch: rootSearch,
  notFoundComponent: NotFound,
});

function route<TPath extends string>(path: TPath, view: View) {
  return {
    getParentRoute: () => rootRoute,
    path,
    staticData: viewData(view),
  } as const;
}

/** The bare address opens the layout last chosen, list or board. */
function Home() {
  return (
    <Redirect
      to={
        localStorage.getItem("tracker.view") === "board" ? "/board" : "/issues"
      }
    />
  );
}

const homeRoute = createRoute({ ...route("/", "home"), component: Home });
const issuesRoute = createRoute({
  ...route("/issues", "issues"),
  validateSearch: listSearch,
  component: IssueView,
});
const issueRoute = createRoute({
  ...route("/issues/$identifier", "issue"),
  component: IssuePage,
});
const boardRoute = createRoute({
  ...route("/board", "board"),
  validateSearch: listSearch,
  component: IssueView,
});
const forumRoute = createRoute({
  ...route("/forum", "forum"),
  validateSearch: forumSearch,
  component: Forum,
});
const forumThreadRoute = createRoute({
  ...route("/forum/$identifier", "forum-thread"),
  component: ForumThreadPage,
});
const projectsRoute = createRoute({
  ...route("/projects", "projects"),
  validateSearch: projectsSearch,
  component: Projects,
});
const projectRoute = createRoute({
  ...route("/projects/$slug", "project"),
  validateSearch: listSearch,
  component: IssueView,
});
const actorsRoute = createRoute({
  ...route("/actors", "actors"),
  validateSearch: actorsSearch,
  component: Actors,
});
const actorRoute = createRoute({
  ...route("/actors/$key", "actor"),
  validateSearch: actorsSearch,
  component: Actors,
});
const activityRoute = createRoute({
  ...route("/activity", "activity"),
  validateSearch: activitySearch,
  component: GlobalActivity,
});
const settingsRoute = createRoute({
  ...route("/settings", "settings"),
  component: SettingsPage,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  issuesRoute,
  issueRoute,
  boardRoute,
  forumRoute,
  forumThreadRoute,
  projectsRoute,
  projectRoute,
  actorsRoute,
  actorRoute,
  activityRoute,
  settingsRoute,
]);

/** Motion is on unless the system or the in-app switch turns it off. */
function motionAllowed() {
  return !prefersReducedMotion() && feedbackPreferences.read("motion");
}

const traversals = new Set(["BACK", "FORWARD", "GO"]);

/** Tracker's router; tests pass a memory history. */
export function createTrackerRouter(history?: RouterHistory) {
  let traversal = false;
  const router = createRouter({
    routeTree,
    parseSearch,
    stringifySearch,
    defaultErrorComponent: ConsoleRouteError,
    // The window's scroll per history entry; a windowed list then puts its
    // first visible row back exactly (data/list-restore.ts).
    scrollRestoration: true,
    ...(history === undefined ? {} : { history }),
  });
  installViewTransitions(router, router.history, motionAllowed);
  // Back and Forward leave focus alone, so the restored scroll position of
  // a long list is not pulled up to its heading.
  router.history.subscribe(({ action }) => {
    traversal = traversals.has(action.type);
  });
  focusOnNavigate(router, (event) =>
    !traversal && event.pathChanged ? ["#main-heading"] : [],
  );
  return router;
}
