import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Outlet } from "@tanstack/react-router";
import { routerHrefLink } from "@shepherdjerred/console-client";
import { Plus } from "lucide-react";
import {
  BackLink,
  Banner,
  Button,
  ConsoleShell,
  Dialog,
  HeaderBar,
  ShortcutSheet,
  ToastProvider,
} from "@shepherdjerred/console-ui";
import { api, queryClient, type BootstrapData } from "#client/data/api.ts";
import { bootstrapKey, listsKey } from "#client/data/cache.ts";
import { ErrorNotice } from "#client/ui/ui.tsx";
import { NewIssue, type IssuePrefill } from "#client/issues/issue-form.tsx";
import { ControlsLayer } from "#client/controls/bulk-bar.tsx";
import { SearchPickerHost } from "#client/controls/search-picker.tsx";
import { selectionScope } from "#client/controls/selection.ts";
import { subscribeActor, useCurrentActor } from "#client/data/identity.ts";
import { viewPrefill } from "#client/views/filters.ts";
import { IssueDetail } from "#client/issues/issue-detail.tsx";
import { Palette } from "./palette.tsx";
import {
  TrackerFooter,
  TrackerNav,
  IdentityModal,
  currentApp,
  switcherApps,
} from "./navigation.tsx";
import { paletteStore } from "./palette-store.ts";
import { trackerTheme } from "#client/ui/theme.ts";
import { useIssueList, usePeek } from "#client/issues/issue-list-query.ts";
import { useIssue } from "#client/issues/issue-query.ts";
import { useForumThreadTitle } from "#client/forum/thread-query.ts";
import { shortcutRegistry, useShortcuts } from "./shortcuts.ts";
import {
  actionTargets,
  shellActions,
  type Overlay,
  type Shell as ShellState,
} from "./shell-actions.ts";
import { useRoute, type RouteInfo } from "./route.ts";
import { useTeamKey } from "./team.ts";
import { useLiveUpdates } from "#client/live/connection.ts";
import { LiveAnnouncer, LiveIndicator } from "#client/live/presence.tsx";
import { ViewSkeleton } from "#client/issues/issue-view.tsx";
import {
  ActivitySkeleton,
  ActorsSkeleton,
  DetailSkeleton,
  SettingsSkeleton,
} from "#client/ui/skeleton.tsx";
import { feedback } from "#client/feedback/index.ts";
import { ShellProvider, type ShellContext } from "./shell-context.ts";
import {
  useGo,
  useListSearch,
  usePageLocation,
} from "#client/routes/navigation.tsx";
import { DuePickerHost } from "#client/due/due-picker.tsx";
import { useCreateRequests } from "#client/hierarchy/hierarchy-actions.ts";
import { ParentDialog } from "#client/hierarchy/parent-field.tsx";
import { useVisibleViews } from "#client/saved-views/view-params.ts";

subscribeActor(() => {
  void queryClient.invalidateQueries({ queryKey: bootstrapKey });
  void queryClient.invalidateQueries({ queryKey: ["issue"] });
  void queryClient.invalidateQueries({ queryKey: listsKey });
  void queryClient.invalidateQueries({ queryKey: ["forum"] });
});

const headings = {
  home: "Tracker",
  issues: "Issues",
  board: "Board",
  forum: "Forum",
  "forum-thread": "Forum",
  projects: "Projects",
  actors: "Actors",
  activity: "Activity",
  settings: "Settings",
  "not-found": "Page not found",
} as const;

function makeTrackerNav(
  bootstrap: BootstrapData | undefined,
  teamKey: string | undefined,
): (close?: () => void) => React.JSX.Element {
  return (close) => (
    <TrackerNav bootstrap={bootstrap} teamKey={teamKey} close={close} />
  );
}

function makeTrackerFooter(
  setOverlay: (next: Overlay) => void,
): (close?: () => void) => React.JSX.Element {
  return (close) => (
    <TrackerFooter
      close={close}
      help={() => {
        setOverlay("help");
      }}
      identity={() => {
        setOverlay("identity");
      }}
    />
  );
}

function pageHeading(route: RouteInfo, data: BootstrapData | undefined) {
  if (route.view === "issue") {
    return route.identifier ?? headings.issues;
  }
  if (route.view === "forum-thread") {
    return route.forumIdentifier ?? headings.forum;
  }
  if (route.view === "project") {
    return (
      data?.projects.find((project) => project.slug === route.projectSlug)
        ?.name ??
      route.projectSlug ??
      headings.projects
    );
  }
  return route.view === "actor"
    ? (route.actorKey ?? headings.actors)
    : headings[route.view];
}

/**
 * The header bar above every page: its `<h1>`, the live indicator and New
 * issue. On an issue or a forum thread the `<h1>` is the identifier, read
 * with the record's title; the title below it is the page's first `<h2>`.
 * A forum thread's bar also leads with a link back to the forum.
 */
function PageHeader({
  heading,
  recordTitle,
  route,
  writesEnabled,
  newIssue,
}: {
  heading: string;
  /** The open issue's or forum thread's title, once it has loaded. */
  recordTitle: string | undefined;
  route: RouteInfo;
  writesEnabled: boolean;
  newIssue: () => void;
}) {
  const thread = route.view === "forum-thread";
  return (
    <HeaderBar
      titleId="main-heading"
      {...(thread
        ? {
            lead: (
              <BackLink
                href="/forum"
                label="Forum"
                renderLink={routerHrefLink}
              />
            ),
          }
        : {})}
      title={
        recordTitle !== undefined && (thread || route.view === "issue") ? (
          <>
            {heading}
            <span className="ui-sr-only">: {recordTitle}</span>
          </>
        ) : (
          heading
        )
      }
      // Live sits with the actions, so on a phone it shares the title's row.
      actions={
        <>
          <LiveIndicator className="header-live" />
          <Button
            className="header-new-issue"
            variant="primary"
            aria-keyshortcuts="C"
            disabled={!writesEnabled}
            onClick={newIssue}
          >
            <Plus aria-hidden="true" />
            New issue
          </Button>
        </>
      }
    />
  );
}

/** The routed page's shape while the workspace it needs is loading. */
function WorkspaceSkeleton({ route }: { route: RouteInfo }) {
  switch (route.view) {
    case "issue": {
      return <DetailSkeleton identifier={route.identifier ?? ""} />;
    }
    case "activity": {
      return <ActivitySkeleton />;
    }
    case "actors":
    case "actor":
    case "projects": {
      return <ActorsSkeleton />;
    }
    case "forum":
    case "forum-thread": {
      return (
        <div className="reading-page">
          <ActivitySkeleton />
        </div>
      );
    }
    case "settings": {
      return <SettingsSkeleton />;
    }
    case "home":
    case "issues":
    case "board":
    case "project":
    case "not-found": {
      return <ViewSkeleton board={route.view === "board"} />;
    }
  }
}

/**
 * The peek shown while its dialog is open and while it animates closed, so
 * it leaves with its content rather than as an empty frame.
 */
function useShownPeek(identifier: string | undefined) {
  const [shown, setShown] = useState(identifier);
  if (identifier !== undefined && identifier !== shown) {
    setShown(identifier);
  }
  return identifier ?? shown;
}

/**
 * The shell's one open overlay. The shell's search buttons open the palette
 * through its store, and the palette closes itself through it; the overlay
 * follows both ways.
 */
function useOverlay() {
  const [overlay, setOverlayState] = useState<Overlay>();
  const setOverlay = (next: Overlay | undefined) => {
    if (next === "palette" && overlay !== "palette") {
      feedback("palette");
    }
    paletteStore.setOpen(next === "palette");
    setOverlayState(next);
  };
  const paletteOpen = paletteStore.useOpen();
  if (paletteOpen && overlay !== "palette") {
    setOverlay("palette");
  } else if (!paletteOpen && overlay === "palette") {
    setOverlayState(undefined);
  }
  return [overlay, setOverlay] as const;
}

/** The issue peeked from a list, over it. */
function PeekDialog({
  peek,
  shown,
  bootstrap,
}: {
  peek: { identifier: string | undefined; close: () => void };
  /** The issue shown, kept while the dialog animates closed. */
  shown: string | undefined;
  bootstrap: BootstrapData;
}) {
  return (
    <Dialog
      title={shown ?? "Issue"}
      size="xl"
      open={peek.identifier !== undefined}
      onOpenChange={(next) => {
        if (!next) peek.close();
      }}
    >
      {/* Pickers opened in the peek render in it; the peek leaves
          the list's keys working (shortcuts.ts). */}
      <div className="peek" data-picker-scope="peek">
        <SearchPickerHost bootstrap={bootstrap} scope="peek" />
        <DuePickerHost scope="peek" />
        {shown !== undefined && (
          <IssueDetail
            identifier={shown}
            bootstrap={bootstrap}
            peek
            close={peek.close}
          />
        )}
      </div>
    </Dialog>
  );
}

/** The persistent layout: navigation, overlays and shortcuts outlive every route. */
export function Shell() {
  const bootstrap = useQuery({
    queryKey: ["bootstrap"],
    queryFn: () => api.meta.bootstrap.query(),
  });
  const navigate = useGo();
  const { pathname } = usePageLocation();
  const search = useListSearch();
  const route = useRoute();
  const data = bootstrap.data;
  const teamKey = useTeamKey(data);
  const issues = useIssueList(route, teamKey);
  const peek = usePeek(route.isList);
  const pageIssue = useIssue(route.identifier);
  const threadTitle = useForumThreadTitle(
    route.forumIdentifier,
    data?.forumEnabled === true,
  );
  const recordTitle = pageIssue.data?.title ?? threadTitle;
  useLiveUpdates(data?.liveUpdatesEnabled === true);
  const [overlay, setOverlay] = useOverlay();
  const shownPeek = useShownPeek(peek.identifier);
  const [current, setCurrent] = useState<string>();
  // Each New issue opens fresh, with the fields the caller filled in.
  const [draft, setDraft] = useState<{ id: number; prefill: IssuePrefill }>({
    id: 0,
    prefill: {},
  });
  const actor = useCurrentActor();
  const scope = route.isList ? selectionScope(pathname, search) : "";
  const prefill = viewPrefill(search, {
    teamKey: teamKey ?? "",
    projectSlug: route.projectSlug,
    me: actor.key,
  });
  const create = (next: IssuePrefill = {}) => {
    setDraft((known) => ({ id: known.id + 1, prefill: next }));
    setOverlay("create");
  };
  useCreateRequests(create);
  const views = useVisibleViews(data, teamKey);
  const shellState: ShellState = {
    route,
    list: issues,
    peek,
    current,
    navigate,
    overlay,
    setOverlay,
    selectionScope: scope,
    create,
    prefill,
    views,
    teamKey,
  };
  const actions = shellActions(shellState);
  const onKeyDown = useShortcuts(
    (key) => actions[key]?.() ?? false,
    overlay !== undefined,
  );
  const heading = pageHeading(route, data);
  const closeOverlay = () => {
    setOverlay(undefined);
  };
  const newIssue = () => {
    create();
  };
  const context: ShellContext | undefined =
    data === undefined || teamKey === undefined
      ? undefined
      : {
          bootstrap: data,
          teamKey,
          view: route.view,
          list: issues,
          current,
          setCurrent,
          openPeek: peek.open,
          create,
          selectionScope: scope,
        };
  return (
    <div className="app-shell" ref={onKeyDown}>
      <title>
        {`${recordTitle === undefined ? heading : `${heading} · ${recordTitle}`} — Tracker`}
      </title>
      <ConsoleShell
        app={currentApp}
        apps={switcherApps}
        navLabel="Main navigation"
        theme={trackerTheme}
        palette={{ store: paletteStore, label: "Search and commands" }}
        nav={makeTrackerNav(data, teamKey)}
        sidebarFooter={makeTrackerFooter(setOverlay)}
        topBarActions={
          <button
            type="button"
            className="ui-topbar-btn"
            aria-label="New issue"
            aria-keyshortcuts="C"
            disabled={data?.writesEnabled !== true}
            onClick={newIssue}
          >
            <Plus aria-hidden="true" />
          </button>
        }
      >
        <PageHeader
          heading={heading}
          recordTitle={recordTitle}
          route={route}
          writesEnabled={data?.writesEnabled === true}
          newIssue={newIssue}
        />
        <main id="main" className="tracker-main" tabIndex={-1}>
          {bootstrap.error !== null && <ErrorNotice error={bootstrap.error} />}
          {context === undefined ? (
            <WorkspaceSkeleton route={route} />
          ) : (
            <>
              {!context.bootstrap.writesEnabled && (
                <Banner severity="info">
                  Tracker is read-only while migration is in progress.
                </Banner>
              )}
              <ShellProvider value={context}>
                <Outlet />
              </ShellProvider>
            </>
          )}
        </main>
      </ConsoleShell>
      {context !== undefined && (
        <>
          <NewIssue
            key={draft.id}
            open={overlay === "create"}
            close={closeOverlay}
            bootstrap={context.bootstrap}
            teamKey={context.teamKey}
            prefill={draft.prefill}
            onCreated={(value, view) => {
              if (view) {
                // The new issue's page takes over the screen at once; the
                // dialog it came from does not linger over it.
                setDraft((known) => ({ id: known.id + 1, prefill: {} }));
                navigate(`/issues/${value}`);
              }
            }}
          />
          <ParentDialog />
          {/* Leaving the list leaves the peek at once: its page has taken
              over (morphing out of it), so no closing copy lingers. */}
          {route.isList && (
            <PeekDialog
              peek={peek}
              shown={shownPeek}
              bootstrap={context.bootstrap}
            />
          )}
        </>
      )}
      {context !== undefined && (
        <Palette
          bootstrap={context.bootstrap}
          targets={actionTargets(shellState)}
          prefill={prefill}
          views={views}
          teamKey={context.teamKey}
          action={(key) => {
            actions[key]?.();
          }}
          navigate={(to) => {
            // Opening an issue or forum thread from the palette morphs into it.
            navigate(to, {
              viewTransition:
                to.startsWith("/issues/") || to.startsWith("/forum"),
            });
          }}
          create={create}
        />
      )}
      <ShortcutSheet
        registry={shortcutRegistry}
        open={overlay === "help"}
        onOpenChange={(next) => {
          if (!next) closeOverlay();
        }}
      />
      <IdentityModal open={overlay === "identity"} onClose={closeOverlay} />
      {context !== undefined && (
        <ControlsLayer bootstrap={context.bootstrap} scope={scope} />
      )}
      <ToastProvider />
      <LiveAnnouncer />
    </div>
  );
}
