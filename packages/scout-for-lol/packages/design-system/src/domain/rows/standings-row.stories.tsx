import type { Meta, StoryObj } from "@storybook/react-vite";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { RowList } from "./row-list.tsx";
import { StandingsRow } from "./standings-row.tsx";

const meta = {
  title: "Domain/StandingsRow",
  component: StandingsRow,
  tags: ["autodocs"],
  args: { name: "RiverQuartz", value: "+104", place: 1 },
  decorators: [
    (story) => <Panel style={{ maxWidth: "40rem" }}>{story()}</Panel>,
  ],
} satisfies Meta<typeof StandingsRow>;

export default meta;

type Story = StoryObj<typeof meta>;

const standings = [
  { name: "RiverQuartz", gain: 104 },
  { name: "Northstar", gain: 63 },
  { name: "TidalWren", gain: 51 },
  { name: "Marrow", gain: 12 },
];

function StandingsTable() {
  return (
    <RowList ordered aria-label="Standings">
      {standings.map((entry, index) => (
        <StandingsRow
          key={entry.name}
          place={index + 1}
          name={entry.name}
          value={`+${String(entry.gain)}`}
          share={entry.gain / 104}
          you={entry.name === "Northstar"}
          href={`#${entry.name}`}
        />
      ))}
    </RowList>
  );
}

export const Table: Story = { render: () => <StandingsTable /> };

export const WithoutPlaces: Story = {
  render: () => (
    <RowList aria-label="1v1 records">
      <StandingsRow name="RiverQuartz" value="9 wins, 2 losses" />
      <StandingsRow name="Northstar" value="6 wins, 4 losses" you />
    </RowList>
  ),
};

export const WithRing: Story = {
  args: {
    detail: "9 days left",
    ring: (
      <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
        <circle
          cx="16"
          cy="16"
          r="13"
          fill="none"
          stroke="var(--scout-color-primary)"
          strokeWidth="3"
        />
      </svg>
    ),
  },
};

export const LongName: Story = {
  args: {
    name: "A summoner with a name that is much too long to sit on one line",
    share: 0.8,
  },
};

export const Empty: Story = { args: { value: "0", share: 0 } };

export const ErrorValue: Story = { args: { value: "No data" } };

export const Phone: Story = {
  render: () => <StandingsTable />,
  decorators: [phoneFrame],
};
