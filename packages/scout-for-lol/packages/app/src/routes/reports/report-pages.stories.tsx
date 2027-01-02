import { ReportIdSchema } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { ReportListView } from "#src/components/report/report-list-view.tsx";
import { ReportView } from "#src/components/report/report-view.tsx";
import {
  CHANNELS,
  GUILD_ID,
  LONG_TITLE,
  seedViewer,
} from "#src/lib/storybook/competition-seeds.ts";
import {
  ranked,
  report,
  REPORT_ORGANIZER,
  REPORT_READER,
  run,
} from "#src/lib/storybook/report-seeds.ts";

const noop = () => {
  // Stories have nowhere to go.
};

const meta = {
  title: "Report/Pages",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const REPORTS = [
  report(1),
  report(2, { title: "How my Ahri is doing", cronExpression: "0 9 * * *" }),
  report(3, {
    title: "Weekly server recap",
    isSystemManaged: true,
    lastRunStatus: "FAILED",
  }),
  report(4, { title: "Flex nights", isEnabled: false }),
];

function list(reports: typeof REPORTS, permissions = REPORT_ORGANIZER): Story {
  return {
    parameters: { seedQueries: [seedViewer(permissions)] },
    render: () => (
      <ReportListView
        guildId={GUILD_ID}
        serverName="Rift Study Group"
        reports={reports}
        channels={CHANNELS}
        canCreate={permissions === REPORT_ORGANIZER}
      />
    ),
  };
}

export const List: Story = list(REPORTS);
export const ListReadOnly: Story = list(REPORTS, REPORT_READER);
export const ListEmpty: Story = list([]);
export const ListLongNames: Story = list([
  report(1, { title: LONG_TITLE }),
  report(4, { title: LONG_TITLE, isEnabled: false }),
]);
export const ListLoading: Story = { render: () => <FriendlyPageLoading /> };
export const ListError: Story = {
  render: () => (
    <FriendlyPageUnavailable
      id="reports-h"
      title="Reports"
      lead="Scout could not be reached."
      onRetry={noop}
    />
  ),
};

const RANKED = ranked([
  ["Northstar and RiverQuartz", 0.67],
  ["Oakheart and TidalWren", 0.61],
  ["Marrow and Oakheart", 0.54],
]);

function one(
  value = report(1),
  runs = [run(1, { visualization: RANKED }), run(2), run(3), run(4), run(5)],
  permissions = REPORT_ORGANIZER,
): Story {
  return {
    parameters: { seedQueries: [seedViewer(permissions)] },
    render: () => (
      <ReportView
        guildId={GUILD_ID}
        reportId={ReportIdSchema.parse(value.id)}
        report={value}
        runs={runs}
        channels={CHANNELS}
      />
    ),
  };
}

export const One: Story = one();
const [WIN_RATES] = RANKED?.series ?? [];

/** A ready-made report keeps more columns than the bars draw. */
export const OneSeveralColumns: Story = one(report(1), [
  run(1, {
    visualization:
      RANKED === null || WIN_RATES === undefined
        ? null
        : {
            ...RANKED,
            series: [
              WIN_RATES,
              { ...WIN_RATES, id: "All:games", metric: "games" },
            ],
          },
    renderedContent: [
      "1. Northstar and RiverQuartz: 67% win rate, 8 wins, 12 games",
      "2. Oakheart and TidalWren: 61% win rate, 11 wins, 18 games",
      "3. Marrow and Oakheart: 54% win rate, 7 wins, 13 games",
    ].join("\n"),
  }),
  run(2),
  run(3),
]);
export const OneReadOnly: Story = one(
  report(1),
  [run(1), run(2)],
  REPORT_READER,
);
export const OneSystem: Story = one(
  report(3, { title: "Weekly server recap", isSystemManaged: true }),
);
export const OneNeverPosted: Story = one(
  report(1, { isEnabled: false, lastRunStatus: null }),
  [],
);
export const OneFailed: Story = one(report(1, { lastRunStatus: "FAILED" }), [
  run(1, {
    status: "FAILED",
    deliveryState: "NOT_REQUESTED",
    errorMessage: "The query took too long.",
    renderedContent: null,
  }),
  run(2, {
    deliveryState: "FAILED",
    deliveryError: "Scout can't send messages there.",
  }),
  run(3),
]);
export const OneNotPosted: Story = one(report(1), [
  run(1, {
    deliveryState: "FAILED",
    deliveryError: "Scout can't send messages there.",
    visualization: RANKED,
  }),
  run(2),
]);
export const OneLongNames: Story = one(
  report(1, { title: LONG_TITLE, description: "Ranked games, last 30 days." }),
);
