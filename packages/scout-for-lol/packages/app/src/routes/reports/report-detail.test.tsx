import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  P,
  ReportIdSchema,
} from "@scout-for-lol/data";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, test } from "vitest";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";
import { ReportDetail } from "./report-detail.tsx";

const guildId = DiscordGuildIdSchema.parse("1084396924348997663");
const channelId = DiscordChannelIdSchema.parse("1084396924348997666");
const ownerId = DiscordAccountIdSchema.parse("300000000000000001");
const reportId = ReportIdSchema.parse(42);

const SAMPLE_QUERY = `SELECT COUNT(*) AS games, AVG(win::INT) AS win_rate
FROM match_participants
WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 7 DAY
GROUP BY player
ORDER BY games DESC
LIMIT 10
RENDER leaderboard`;

function renderReportDetail(options: { debugEnabled: boolean }): string {
  const client = createStoryQueryClient([]);
  const trpc = createTRPCOptionsProxy({
    client: storyTrpcClient,
    queryClient: client,
  });

  client.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
    {
      id: guildId,
      name: "Test guild",
      icon: null,
      isOwner: true,
      isDiscordAdmin: true,
      customsHistoryAvailable: false,
      hallOfFameEnabled: false,
      permissions: [
        P("reports", "read"),
        P("reports", "update"),
        P("reports", "run"),
        P("reports", "delete"),
      ],
    },
  ]);
  client.setQueryData(
    trpc.guild.listChannels.queryOptions({ guildId }).queryKey,
    [{ id: channelId, name: "match-reports", parentId: null }],
  );
  client.setQueryData(
    trpc.report.get.queryOptions({ guildId, reportId }).queryKey,
    {
      report: {
        id: reportId,
        serverId: guildId,
        ownerId,
        channelId,
        title: "Weekly Server Recap",
        description: "Weekly games and win rate.",
        queryText: SAMPLE_QUERY,
        isEnabled: true,
        isSystemManaged: false,
        systemSource: null,
        sourceCompetitionId: null,
        cronExpression: "0 0 * * 1",
        scheduleTimezone: "America/Los_Angeles",
        nextScheduledRunAt: null,
        lastScheduledRunAt: null,
        lastScheduledLocalDate: null,
        lastRunStatus: null,
        lastRunError: null,
        createdTime: "2026-08-01T00:00:00.000Z",
        updatedTime: "2026-08-01T00:00:00.000Z",
        revision: 1,
      },
      runs: [],
    },
  );
  client.setQueryData(["backend-version"], {
    version: "2.0.0-1",
    gitSha: "abcdef1",
    contractHash: "dev",
    canViewContractMismatch: options.debugEnabled,
  });

  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TRPCProvider trpcClient={storyTrpcClient} queryClient={client}>
        <MemoryRouter
          initialEntries={[`/g/${guildId}/reports/${reportId.toString()}`]}
        >
          <Routes>
            <Route
              path="/g/:guildId/reports/:reportId"
              element={<ReportDetail />}
            />
          </Routes>
        </MemoryRouter>
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

describe("ReportDetail", () => {
  test("hides the raw Query card when debug mode is disabled while keeping definition and actions", () => {
    const html = renderReportDetail({ debugEnabled: false });
    expect(html).toContain("Weekly Server Recap");
    expect(html).toContain("Definition");
    expect(html).toContain("Edit in Explore");
    expect(html).toContain('href="/explore"');
    expect(html).toContain("Run now");
    expect(html).toContain("Explore over time");
    expect(html).toContain("Run history");
    expect(html).not.toContain("match_participants");
    expect(html).not.toContain("Copy query");
  });

  test("shows the raw Query card when debug mode is enabled", () => {
    const html = renderReportDetail({ debugEnabled: true });
    expect(html).toContain("match_participants");
    expect(html).toContain("Definition");
  });
});
