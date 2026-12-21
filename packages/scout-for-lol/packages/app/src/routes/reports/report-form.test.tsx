import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, test } from "vitest";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";
import {
  buildInitialReportFormState,
  DEFAULT_NEW_REPORT_CRON,
  ReportForm,
} from "./report-form.tsx";

const guildId = DiscordGuildIdSchema.parse("1084396924348997663");
const channelId = DiscordChannelIdSchema.parse("1084396924348997666");

function renderReportForm(options: { debugEnabled: boolean }): string {
  const client = createStoryQueryClient([]);
  const trpc = createTRPCOptionsProxy({
    client: storyTrpcClient,
    queryClient: client,
  });
  client.setQueryData(
    trpc.guild.listChannels.queryOptions({ guildId }).queryKey,
    [{ id: channelId, name: "match-reports", parentId: null }],
  );
  client.setQueryData(["backend-version"], {
    version: "2.0.0-1",
    gitSha: "abcdef1",
    contractHash: "dev",
    canViewContractMismatch: options.debugEnabled,
  });

  const router = createMemoryRouter(
    [{ path: "/g/:guildId/reports/new", element: <ReportForm /> }],
    { initialEntries: [`/g/${guildId}/reports/new`] },
  );

  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TRPCProvider trpcClient={storyTrpcClient} queryClient={client}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

describe("ReportForm", () => {
  test("hides ScoutQL authoring and query reference when debug mode is disabled", () => {
    const html = renderReportForm({ debugEnabled: false });
    expect(html).toContain("Use a preset");
    expect(html).toContain("Describe a report");
    expect(html).not.toContain("Write a query");
    expect(html).not.toContain("ScoutQL query");
    expect(html).not.toContain("Query reference");
    expect(html).toContain("Weekly Server Recap");
    expect(html).toContain("KDA Leaders");
    expect(html).toContain("Most Games Played");
    expect(html).toContain("Inting / Most Deaths Board");
    expect(html).toContain("Most-Played Champions");
  });

  test("shows ScoutQL authoring and query reference when debug mode is enabled", () => {
    const html = renderReportForm({ debugEnabled: true });
    expect(html).toContain("Write a query");
    expect(html).toContain("ScoutQL query");
    expect(html).toContain("Query reference");
  });

  test("pre-fills smart defaults for a new report", () => {
    const state = buildInitialReportFormState({
      existing: undefined,
      firstChannelId: channelId,
      timezone: "America/Los_Angeles",
    });
    expect(state.channelId).toBe(channelId);
    expect(state.cronExpression).toBe(DEFAULT_NEW_REPORT_CRON);
    expect(state.scheduleTimezone).toBe("America/Los_Angeles");
    expect(state.queryText.length).toBeGreaterThan(0);
  });
});
