import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import type { MediaUser } from "#shared/contract.ts";
import { ManageIssuesPage } from "./manage-page.tsx";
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
  issueWriter: "support",
};

const member: MediaUser = {
  id: "10000000-0000-4000-8000-000000000002",
  plexAccountId: "2",
  displayName: "Mei",
  role: "member",
  restricted: false,
  version: 1,
  issueWriter: "support",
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
  test("shows requester replies from Support", () => {
    const html = renderPage(<MemberIssuesPage user={member} />, (client) => {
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
    });
    expect(html).toContain("Support cases");
    expect(html).toContain("SUP-23");
    expect(html).toContain("Waiting on you");
    expect(html).toContain("/media/episode-1");
    expect(html).toContain("The subtitles were replaced.");
    expect(html).toContain("Refresh");
    expect(html).not.toContain("Earlier reports");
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

  test("links operators to the Media Support queue", () => {
    const html = renderPage(<ManageIssuesPage />);
    expect(html).toContain("support.tailnet-1a49.ts.net/?product=media");
    expect(html).toContain("report-time diagnostics");
  });
});
