import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { NotificationListSchema } from "#shared/api.ts";
import { NotificationPreferencesSchema } from "#shared/notifications/preferences.ts";
import { UserSchema } from "#shared/contract.ts";
import { TopBar } from "#client/shell/top-bar.tsx";
import { NotificationsPage } from "./page.tsx";
import { PreferencesForm } from "./preferences-form.tsx";
import { NOTIFICATIONS_KEY } from "./use-notifications.ts";

const owner = UserSchema.parse({
  id: "00000000-0000-4000-8000-000000000002",
  plexAccountId: "owner-ui",
  displayName: "Robin Owner",
  role: "owner",
  restricted: false,
  version: 1,
});
const member = UserSchema.parse({
  ...owner,
  id: "00000000-0000-4000-8000-000000000003",
  plexAccountId: "member-ui",
  displayName: "Mei Member",
  role: "member",
});

const basePrefs = NotificationPreferencesSchema.parse({
  email: "user@example.com",
  emailVerified: true,
  discordLinked: true,
  discordAvailable: true,
  inAppEnabled: true,
  emailEnabled: true,
  discordEnabled: false,
  upgrades: false,
  removalCompleted: false,
  subtitlesReady: true,
  issues: true,
  requestStalled: true,
  newRequests: false,
  version: 1,
});

function renderWithRouter(
  element: React.ReactElement,
  client: QueryClient,
  initialPath = "/notifications",
) {
  const router = createMemoryRouter([{ path: "*", element }], {
    initialEntries: [initialPath],
  });
  try {
    return renderToString(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  } finally {
    router.dispose();
  }
}

describe("Wave 5.3 sensible notifications UI", () => {
  test("preferences form exposes sensible toggles and restricts new member requests to owners", () => {
    const memberHtml = renderWithRouter(
      <PreferencesForm
        user={member}
        preferences={basePrefs}
        saved={false}
        onSaved={vi.fn()}
        onRefresh={vi.fn(() => Promise.resolve())}
      />,
      new QueryClient(),
    );
    expect(memberHtml).toContain("In-app notifications");
    expect(memberHtml).toContain("Subtitles ready");
    expect(memberHtml).not.toContain("Issue updates");
    expect(memberHtml).toContain("Stalled requests");
    expect(memberHtml).not.toContain("New member requests");

    const ownerHtml = renderWithRouter(
      <PreferencesForm
        user={owner}
        preferences={{ ...basePrefs, newRequests: true }}
        saved={false}
        onSaved={vi.fn()}
        onRefresh={vi.fn(() => Promise.resolve())}
      />,
      new QueryClient(),
    );
    expect(ownerHtml).toContain("New member requests");
  });

  test("top-bar bell shows unread count for unread in_app notifications and clears when read", () => {
    const unreadRows = NotificationListSchema.parse([
      {
        id: "del-1",
        channel: "in_app",
        state: "accepted",
        version: 1,
        failureReason: null,
        providerStatus: null,
        attempts: 0,
        acceptedAt: "2026-12-21T12:00:00.000Z",
        readAt: null,
        title: "The Bear Season 1 has requested subtitles ready (8 episodes)",
        body: "Episodes: E01, E02, E03, E04, E05, E06, E07, E08",
        href: "/media/bear-1",
        createdAt: "2026-12-21T12:00:00.000Z",
        event: {
          id: "evt-1",
          mediaId: "bear-1",
          kind: "subtitles_ready",
          media: null,
        },
      },
      {
        id: "del-2",
        channel: "in_app",
        state: "accepted",
        version: 1,
        failureReason: null,
        providerStatus: null,
        attempts: 0,
        acceptedAt: "2026-12-21T12:01:00.000Z",
        readAt: null,
        title: "Issue reported for Dune: Part Two",
        body: "Mei reported subtitle issue: out of sync",
        href: "/manage/issues",
        createdAt: "2026-12-21T12:01:00.000Z",
        event: {
          id: "evt-2",
          mediaId: "dune-1",
          kind: "issue_reported",
          media: null,
        },
      },
    ]);

    const unreadClient = new QueryClient();
    unreadClient.setQueryData(NOTIFICATIONS_KEY, unreadRows);
    const bellHtml = renderWithRouter(
      <TopBar user={owner} signingOut={false} onSignOut={vi.fn()} />,
      unreadClient,
      "/library",
    );
    expect(bellHtml).toContain('aria-label="Notifications, 2 unread"');

    const pageHtml = renderWithRouter(
      <NotificationsPage user={owner} />,
      unreadClient,
    );
    expect(pageHtml).toContain("Mark all read");
    expect(pageHtml).toContain(
      "The Bear Season 1 has requested subtitles ready (8 episodes)",
    );
    expect(pageHtml).toContain(
      "Episodes: E01, E02, E03, E04, E05, E06, E07, E08",
    );
    expect(pageHtml).toContain('href="/manage/issues"');

    const readClient = new QueryClient();
    readClient.setQueryData(
      NOTIFICATIONS_KEY,
      unreadRows.map((row) => ({
        ...row,
        readAt: "2026-12-21T12:05:00.000Z",
        providerStatus: "viewed",
      })),
    );
    const clearedBellHtml = renderWithRouter(
      <TopBar user={owner} signingOut={false} onSignOut={vi.fn()} />,
      readClient,
      "/library",
    );
    expect(clearedBellHtml).toContain('aria-label="Notifications"');
    expect(clearedBellHtml).not.toContain("unread");
  });
});
