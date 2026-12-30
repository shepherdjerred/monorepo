import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import type { MediaUser } from "#shared/contract.ts";
import type {
  MediaIssueDetail,
  MediaIssueSummary,
} from "#shared/issues/contract.ts";
import { ManageIssuesView } from "./manage-page.tsx";
import { MemberIssuesPage } from "./member-page.tsx";
import { ReportIssueButton, ReportIssueForm } from "./report-issue-sheet.tsx";
import { supportHistoryKey } from "./issue-api.ts";

const owner: MediaUser = {
  id: "10000000-0000-4000-8000-000000000001",
  plexAccountId: "1",
  displayName: "Robin",
  role: "owner",
  restricted: false,
  version: 1,
};

const member: MediaUser = {
  id: "10000000-0000-4000-8000-000000000002",
  plexAccountId: "2",
  displayName: "Mei",
  role: "member",
  restricted: false,
  version: 1,
};

const openSummary: MediaIssueSummary = {
  id: "issue-open-1",
  mediaId: "episode-1",
  mediaTitle: "In Perpetuity",
  mediaKind: "episode",
  mediaYear: 2022,
  rootMediaId: "series-1",
  rootTitle: "Severance",
  reporter: { id: member.id, displayName: member.displayName },
  category: "subtitles",
  state: "open",
  seasonNumber: 1,
  episodeNumber: 3,
  description: "English subtitles lag by two seconds.",
  ownerNote: null,
  resolutionSummary: null,
  createdAt: "2026-12-21T10:00:00.000Z",
  updatedAt: "2026-12-21T10:00:00.000Z",
  resolvedAt: null,
  eventCount: 1,
};

const resolvedSummary: MediaIssueSummary = {
  ...openSummary,
  id: "issue-resolved-1",
  mediaId: "movie-1",
  mediaTitle: "Dune: Part Two",
  mediaKind: "movie",
  mediaYear: 2024,
  rootMediaId: "movie-1",
  rootTitle: "Dune: Part Two",
  category: "quality",
  state: "resolved",
  seasonNumber: null,
  episodeNumber: null,
  description: "Dark scenes had heavy macroblocking.",
  ownerNote: "Replaced with 2160p Remux.",
  resolutionSummary: "Grabbed PrivateHD Remux and locked upgrades.",
  resolvedAt: "2026-12-21T12:00:00.000Z",
  eventCount: 2,
};

const openDetail: MediaIssueDetail = {
  ...openSummary,
  events: [
    {
      id: "evt-1",
      issueId: openSummary.id,
      kind: "created",
      fromState: null,
      toState: "open",
      note: openSummary.description,
      metadata: null,
      createdAt: openSummary.createdAt,
      actor: { id: member.id, displayName: member.displayName, role: "member" },
    },
  ],
  snapshot: {
    schemaVersion: 1,
    capturedAt: openSummary.createdAt,
    target: {
      mediaId: "episode-1",
      kind: "episode",
      title: "In Perpetuity",
      year: 2022,
      tmdbId: 3_321_991,
      availability: "available",
      parentId: "season-1",
      seasonNumber: 1,
      episodeNumber: 3,
      reportedSeasonNumber: 1,
      reportedEpisodeNumber: 3,
    },
    intent: {
      edition: "default",
      variant: null,
      plexEditionLabel: null,
      upgradeLocked: false,
      availability: "available",
      monitoring: true,
      desiredPresence: true,
      profileName: "TV 2160p",
    },
    assets: [],
    subtitles: [],
    attempts: [],
    plexBindings: [],
    recentOperations: [],
  },
};

function renderPage(
  element: React.ReactElement,
  seed?: (client: QueryClient) => void,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  seed?.(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>{element}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("client/issues UI surfaces", () => {
  test("the Support writer shows requester replies and earlier Media resolution notes", () => {
    const html = renderPage(
      <MemberIssuesPage
        user={{ ...member, issueWriter: "support" }}
        initialItems={[resolvedSummary]}
      />,
      (client) => {
        client.setQueryData(supportHistoryKey(member.id), {
          kind: "data",
          value: [
            {
              id: "SUP-23",
              title: "Subtitles · In Perpetuity",
              state: "waiting-on-customer",
              media: {
                mediaId: "episode-1",
                title: "In Perpetuity",
                episode: "Season 1, episode 3",
              },
              messages: [
                {
                  id: "message-1",
                  body: "The subtitles were replaced.",
                  kind: "reply",
                  createdAt: "2026-12-21T11:00:00.000Z",
                },
              ],
            },
          ],
        });
      },
    );
    expect(html).toContain("Support cases");
    expect(html).toContain("SUP-23");
    expect(html).toContain("Waiting on you");
    expect(html).toContain("/media/episode-1");
    expect(html).toContain("The subtitles were replaced.");
    expect(html).toContain("Replaced with 2160p Remux.");
    expect(html).not.toContain("Reopen issue");
  });

  test("renders ReportIssueButton for both members and owners", () => {
    const memberHtml = renderPage(
      <ReportIssueButton
        user={member}
        target={{ mediaId: "movie-1", title: "Dune: Part Two", kind: "movie" }}
      />,
    );
    expect(memberHtml).toContain("Report an issue");

    const ownerHtml = renderPage(
      <ReportIssueButton
        user={owner}
        target={{ mediaId: "movie-1", title: "Dune: Part Two", kind: "movie" }}
      />,
    );
    expect(ownerHtml).toContain("Report an issue");
  });

  test("ReportIssueForm renders all 7 category pills, series season/episode selectors, and accessible details textarea", () => {
    const html = renderPage(
      <ReportIssueForm
        user={member}
        target={{
          mediaId: "series-1",
          title: "Severance",
          kind: "series",
          seasons: [
            { seasonNumber: 1, title: "Season 1" },
            { seasonNumber: 2, title: "Season 2" },
          ],
        }}
      />,
    );
    expect(html).toContain("Quality");
    expect(html).toContain("Audio / video desync");
    expect(html).toContain("Subtitles");
    expect(html).toContain("Stuck download");
    expect(html).toContain("Wrong release / variant");
    expect(html).toContain("Playback");
    expect(html).toContain("Other");
    expect(html).toContain("Season (optional)");
    expect(html).toContain("Episode (optional)");
    expect(html).toContain("Season 1");
    expect(html).toContain("Season 2");
    expect(html).toContain("Submit report");
    expect(html).toContain("required");
  });

  test("MemberIssuesPage renders status pills, category badges, title links, resolution notes, and reopen button", () => {
    const html = renderPage(
      <MemberIssuesPage
        user={member}
        initialItems={[openSummary, resolvedSummary]}
      />,
    );
    expect(html).toContain("My reported issues");
    expect(html).toContain("Severance — In Perpetuity");
    expect(html).toContain("Dune: Part Two");
    expect(html).toContain("S01E03");
    expect(html).toContain("Subtitles");
    expect(html).toContain("Open");
    expect(html).toContain("Resolved");
    expect(html).toContain("Grabbed PrivateHD Remux and locked upgrades.");
    expect(html).toContain("Replaced with 2160p Remux.");
    expect(html).toContain("Reopen issue");
  });

  test("ManageIssuesView renders triage filters, one-click state transitions, manage links, and diagnostic snapshot JSON inspector", () => {
    const html = renderPage(
      <ManageIssuesView
        user={owner}
        initialItems={[openSummary, resolvedSummary]}
        initialDetails={{ [openSummary.id]: openDetail }}
      />,
    );
    expect(html).toContain("Issues triage");
    expect(html).toContain("Reported by");
    expect(html).toContain("Mei");
    expect(html).toContain("Acknowledge");
    expect(html).toContain("Start triage");
    expect(html).toContain("Resolve");
    expect(html).toContain("Won&#x27;t fix");
    expect(html).toContain("Reopen");
    expect(html).toContain("Manage title (Interactive Search &amp; Subtitles)");
    expect(html).toContain("Diagnostic snapshot (JSON)");
    expect(html).toContain("schemaVersion");
    expect(html).toContain("TV 2160p");
    expect(html).toContain("Copy JSON");
  });
});
