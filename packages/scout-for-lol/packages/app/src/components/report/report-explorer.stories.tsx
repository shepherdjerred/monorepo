import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";
import { ReportQueryPreview } from "./report-query-preview.tsx";
import { ReportQueryViewer } from "./report-query-viewer.tsx";
import { SERVER_PRESETS } from "#src/lib/reports/report-choices.ts";

const GUILD_ID = "377554990325301252";
const PREVIEW_TITLE = "Weekly activity leaders";
const QUERY = SERVER_PRESETS[0]?.query ?? "";

const seedPreview: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(
    trpc.report.previewQuery.queryOptions({
      guildId: GUILD_ID,
      queryText: QUERY,
      title: PREVIEW_TITLE,
      sourceCompetitionId: null,
    }).queryKey,
    {
      columns: [
        { key: "label", label: "Player", format: "text" },
        { key: "games", label: "Games", format: "integer" },
        { key: "win_rate", label: "Win rate", format: "percent" },
      ],
      rows: [
        {
          label: "RiverQuartz",
          dimensions: ["RiverQuartz"],
          keys: ["RiverQuartz"],
          mentionIdentity: null,
          values: [
            { column: "games", value: 41 },
            { column: "win_rate", value: 0.65 },
          ],
        },
        {
          label: "TidalWren",
          dimensions: ["TidalWren"],
          keys: ["TidalWren"],
          mentionIdentity: null,
          values: [
            { column: "games", value: 38 },
            { column: "win_rate", value: 0.62 },
          ],
        },
      ],
      rowsScanned: 48_211,
      renderKind: "LEADERBOARD",
      imageBase64: null,
      visualization: null,
      evidence: [],
    },
  );
};

const meta = {
  title: "Report/Explorer",
  component: ReportQueryViewer,
  tags: ["autodocs"],
} satisfies Meta<typeof ReportQueryViewer>;

export default meta;

type Story = StoryObj<typeof meta>;

export const QueryViewer: Story = {
  args: { queryText: QUERY },
};

export const QueryViewerUnparseable: Story = {
  args: {
    queryText: "SELECT COUNT(*) FROM match_participants RENDER wombat WITH (",
  },
};

export const QueryPreview: Story = {
  args: { queryText: QUERY },
  parameters: { seedQueries: [seedPreview] },
  render: () => (
    <ReportQueryPreview
      guildId={DiscordGuildIdSchema.parse(GUILD_ID)}
      queryText={QUERY}
      title={PREVIEW_TITLE}
      sourceCompetitionId={null}
    />
  ),
};

export const QueryPreviewEmptyQuery: Story = {
  args: { queryText: QUERY },
  render: () => (
    <ReportQueryPreview
      guildId={DiscordGuildIdSchema.parse(GUILD_ID)}
      queryText=""
      title={PREVIEW_TITLE}
      sourceCompetitionId={null}
    />
  ),
};
