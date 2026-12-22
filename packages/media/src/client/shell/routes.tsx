import { createElement, type ComponentType } from "react";
import { Navigate, useRouteError, type RouteObject } from "react-router";
import type { MediaUser } from "#shared/contract.ts";
import { App } from "#client/app.tsx";
import { CalendarPage } from "#client/calendar/page.tsx";
import { Loading, Notice, PageTitle } from "#client/components.tsx";
import { DiscoverFeedPage, DiscoverPage } from "#client/discover/page.tsx";
import { HistoryPage } from "#client/history/page.tsx";
import { WatchedPage } from "#client/watched/page.tsx";
import { HomePage } from "#client/home/page.tsx";
import { MemberIssuesPage } from "#client/issues/member-page.tsx";
import { LibraryAll } from "#client/library/all.tsx";
import { LibraryLeaving } from "#client/library/leaving.tsx";
import { LibraryMine } from "#client/library/mine.tsx";
import { LibraryPage } from "#client/library/page.tsx";
import { LibraryRemoved } from "#client/library/removed.tsx";
import { NotificationCallback } from "#client/notifications/callback.tsx";
import { NotificationsPage } from "#client/notifications/page.tsx";
import { NotificationSettingsPage } from "#client/notifications/settings.tsx";
import { CatalogTitlePage, MediaTitlePage } from "#client/title/page.tsx";
import { HOME_PATH, MovedTo, OwnerOnly } from "./redirects.tsx";
import { useUser } from "./user.ts";

/** A page that takes the signed-in user, as a route element. */
function withUser(page: ComponentType<{ user: MediaUser }>) {
  return function UserPage() {
    return createElement(page, { user: useUser() });
  };
}

const Home = withUser(HomePage);
const LibraryAllSegment = withUser(LibraryAll);
const LibraryMineSegment = withUser(LibraryMine);
const LibraryLeavingSegment = withUser(LibraryLeaving);
const LibraryRemovedSegment = withUser(LibraryRemoved);
const History = withUser(HistoryPage);
const Issues = withUser(MemberIssuesPage);
const Catalog = withUser(CatalogTitlePage);
const Media = withUser(MediaTitlePage);
const Notifications = withUser(NotificationsPage);
const NotificationSettings = withUser(NotificationSettingsPage);

function EmailCallback() {
  return <NotificationCallback user={useUser()} channel="email" />;
}

function DiscordCallback() {
  return <NotificationCallback user={useUser()} channel="discord" />;
}

/** A page that threw, or a part of the client that could not be fetched. */
function RouteError() {
  const error = useRouteError();
  return (
    <>
      <PageTitle title="This page did not load" />
      <Notice error>
        Media could not show this page. Check your connection, then reload.
        {error instanceof Error && <> ({error.message})</>}
      </Notice>
      <div className="action-row">
        <button
          className="button"
          type="button"
          onClick={() => {
            globalThis.location.reload();
          }}
        >
          Reload
        </button>
      </div>
    </>
  );
}

/**
 * The owner's Manage pages. Each is fetched when first opened, so none of
 * this code is in the bundle a household member downloads.
 */
const manageRoutes: RouteObject[] = [
  { index: true, element: <Navigate to="/manage/members" replace /> },
  {
    path: "members",
    lazy: async () => {
      const { HouseholdPage } = await import("#client/manage/household.tsx");
      return { Component: HouseholdPage };
    },
  },
  { path: "household", element: <Navigate to="/manage/members" replace /> },
  {
    path: "system",
    lazy: async () => {
      const { SystemPage } = await import("#client/manage/system/page.tsx");
      return { Component: SystemPage };
    },
  },
  {
    path: "downloads",
    lazy: async () => {
      const { DownloadsPage } = await import("#client/manage/downloads.tsx");
      return { Component: DownloadsPage };
    },
  },
  {
    path: "issues",
    lazy: async () => {
      const { ManageIssuesPage } =
        await import("#client/issues/manage-page.tsx");
      return { Component: ManageIssuesPage };
    },
  },
  {
    path: "quality",
    lazy: async () => {
      const { QualityPage } = await import("#client/manage/quality.tsx");
      return { Component: QualityPage };
    },
  },
  {
    path: "subtitles",
    lazy: async () => {
      const { SubtitlesPage } = await import("#client/manage/subtitles.tsx");
      return { Component: SubtitlesPage };
    },
  },
  {
    path: "plex",
    lazy: async () => {
      const { PlexPage } = await import("#client/manage/plex.tsx");
      return { Component: PlexPage };
    },
  },
  {
    path: "numbering",
    lazy: async () => {
      const { NumberingPage } = await import("#client/manage/numbering.tsx");
      return { Component: NumberingPage };
    },
  },
  {
    path: "providers",
    lazy: async () => {
      const { ProvidersPage } =
        await import("#client/manage/providers/page.tsx");
      return { Component: ProvidersPage };
    },
  },
  {
    path: "activity",
    lazy: async () => {
      const { ActivityPage } = await import("#client/manage/activity.tsx");
      return { Component: ActivityPage };
    },
  },
  { path: "*", element: <Navigate to="/manage/members" replace /> },
];

/**
 * The Library and its segments. Each segment has its own address, so it can
 * be linked and survives a reload; the page around them stays mounted.
 */
const libraryRoutes: RouteObject[] = [
  { index: true, element: <LibraryAllSegment /> },
  { path: "mine", element: <LibraryMineSegment /> },
  { path: "leaving", element: <LibraryLeavingSegment /> },
  { path: "removed", element: <LibraryRemovedSegment /> },
  { path: "*", element: <Navigate to="/library" replace /> },
];

/**
 * Addresses from before Manage and the Library's segments existed. The
 * server still writes some of them into emails, Discord messages, and OAuth
 * returns, and people have them bookmarked.
 */
const movedRoutes: RouteObject[] = [
  // `/requests?interest=<id>` is in every "still watching?" reminder; its
  // query travels with it and Mine marks the request it names.
  { path: "requests", element: <MovedTo path="/library/mine" /> },
  { path: "removals", element: <MovedTo path="/library/leaving" /> },
  { path: "removed", element: <MovedTo path="/library/removed" /> },
  {
    path: "admin",
    element: <MovedTo path="/manage/members" ownerOnly />,
  },
  {
    path: "activity",
    element: <MovedTo path="/manage/activity" ownerOnly />,
  },
];

export const routes: RouteObject[] = [
  {
    path: "/",
    // The session gate: the sign-in page, or the shell around an <Outlet />.
    element: <App />,
    children: [
      {
        // Pathless, so an error replaces the page and leaves the shell.
        errorElement: <RouteError />,
        children: [
          { index: true, element: <Home /> },
          { path: "discover", element: <DiscoverPage /> },
          { path: "discover/:feed", element: <DiscoverFeedPage /> },
          {
            path: "library",
            element: <LibraryPage />,
            children: libraryRoutes,
          },
          { path: "calendar", element: <CalendarPage /> },
          { path: "history", element: <History /> },
          { path: "watched", element: <WatchedPage /> },
          { path: "issues", element: <Issues /> },
          { path: "catalog/:kind/:id", element: <Catalog /> },
          { path: "media/:id", element: <Media /> },
          { path: "notifications", element: <Notifications /> },
          {
            path: "notifications/settings",
            element: <NotificationSettings />,
          },
          // The server writes these two into verification emails and gives
          // the second to Discord as its return address.
          { path: "notifications/email", element: <EmailCallback /> },
          { path: "notifications/discord", element: <DiscordCallback /> },
          {
            path: "manage",
            element: <OwnerOnly />,
            children: [
              {
                // Opening a Manage address directly shows the shell while
                // the area's code arrives.
                hydrateFallbackElement: <Loading />,
                lazy: async () => {
                  const { ManageLayout } =
                    await import("#client/manage/layout.tsx");
                  return { Component: ManageLayout };
                },
                children: manageRoutes,
              },
            ],
          },
          ...movedRoutes,
          { path: "*", element: <Navigate to={HOME_PATH} replace /> },
        ],
      },
    ],
  },
];
