import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { ReportTimeControls } from "./report-time-controls.tsx";
import { SERVER_PRESETS } from "#src/lib/reports/report-choices.ts";

function noop(): void {
  // Story callbacks are deliberately inert.
}

const BOUNDED_QUERY = SERVER_PRESETS[0]?.query ?? "";

const BROKEN_QUERY = `SELECT COUNT(*) AS games
FROM match_participants
WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY
GROUP BY player
RENDER wombat`;

function TimeControlsHarness(props: { initialQuery: string }) {
  const [queryText, setQueryText] = useState(props.initialQuery);
  return (
    <div className="space-y-3">
      <ReportTimeControls queryText={queryText} onChange={setQueryText} />
      <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-scout-border bg-scout-hover/50 p-3 font-mono text-xs leading-5">
        {queryText}
      </pre>
    </div>
  );
}

const meta = {
  title: "Report/Fields",
  component: ReportTimeControls,
  tags: ["autodocs"],
} satisfies Meta<typeof ReportTimeControls>;

export default meta;

type Story = StoryObj<typeof meta>;

const unusedArgs = {
  queryText: BOUNDED_QUERY,
  onChange: noop,
};

export const TimeControls: Story = {
  args: unusedArgs,
  render: () => <TimeControlsHarness initialQuery={BOUNDED_QUERY} />,
};

export const TimeControlsUnavailable: Story = {
  args: unusedArgs,
  render: () => <TimeControlsHarness initialQuery={BROKEN_QUERY} />,
};
