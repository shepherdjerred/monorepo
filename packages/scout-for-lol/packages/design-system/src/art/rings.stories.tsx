import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { crowd, lastTen, server } from "./art.fixtures.ts";
import { GamesRing, PeopleRings, ProgressRing, TimeRing } from "./rings.tsx";

const meta = {
  title: "Art/Rings",
  component: ProgressRing,
  tags: ["autodocs"],
  args: { value: 3, total: 10, you: true },
} satisfies Meta<typeof ProgressRing>;

export default meta;

type Story = StoryObj<typeof meta>;

function Row({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "1.5rem",
        padding: "1.5rem",
        background: "var(--scout-color-surface)",
      }}
    >
      {children}
    </div>
  );
}

export const Progress: Story = {};

export const ProgressSizes: Story = {
  render: () => (
    <Row>
      <ProgressRing value={16} total={24} you size="avatar" />
      <ProgressRing value={16} total={24} you size="row" />
      <ProgressRing value={2} total={3} />
      <ProgressRing
        value={16}
        total={24}
        you
        size="feature"
        label="16 of 24 games won"
      />
    </Row>
  ),
};

export const ProgressExtremes: Story = {
  render: () => (
    <Row>
      <ProgressRing value={0} total={10} you />
      <ProgressRing value={1} total={173} you />
      <ProgressRing value={172} total={173} you />
      <ProgressRing value={10} total={10} you />
      <ProgressRing value={14} total={10} you />
      <ProgressRing value={0} total={0} />
    </Row>
  ),
};

export const Time: Story = {
  render: () => (
    <Row>
      <TimeRing elapsed={22} total={31} you />
      <TimeRing elapsed={22} total={31} />
      <TimeRing elapsed={4} total={7} you />
      <TimeRing elapsed={22} total={31} you size="row" />
    </Row>
  ),
};

export const TimeExtremes: Story = {
  render: () => (
    <Row>
      <TimeRing elapsed={0} total={31} you />
      <TimeRing elapsed={0} total={1} you />
      <TimeRing elapsed={31} total={31} you />
      <TimeRing elapsed={300} total={365} you />
      <TimeRing elapsed={0} total={0} />
    </Row>
  ),
};

export const Games: Story = {
  render: () => (
    <Row>
      <GamesRing
        results={lastTen}
        you
        size="hero"
        label="7 wins and 3 losses in your last 10 games"
      />
      <GamesRing results={lastTen} you />
      <GamesRing results={lastTen} />
      <GamesRing results={lastTen} you size="row" />
      <GamesRing results={lastTen} size="row" />
    </Row>
  ),
};

export const GamesInASeries: Story = {
  render: () => (
    <Row>
      <GamesRing results={["win", "loss", "open"]} you />
      <GamesRing results={["loss", "win", "open"]} />
      <GamesRing results={["win", "loss", "open"]} you size="row" />
    </Row>
  ),
};

export const GamesExtremes: Story = {
  render: () => (
    <Row>
      <GamesRing results={[]} you />
      <GamesRing results={["win"]} you />
      <GamesRing results={["loss"]} you />
      <GamesRing results={Array.from({ length: 12 }, () => "win")} you />
      <GamesRing
        results={Array.from({ length: 40 }, (_, index) =>
          index % 3 === 0 ? "loss" : "win",
        )}
        you
      />
    </Row>
  ),
};

export const People: Story = {
  render: () => (
    <Row>
      <PeopleRings
        people={server}
        label="Games this week: RiverQuartz 31, you 27, TidalWren 22, Oakheart 16, Vesper 12"
      />
      <PeopleRings people={server} size="card" />
    </Row>
  ),
};

export const PeopleExtremes: Story = {
  render: () => (
    <Row>
      <PeopleRings people={[]} />
      <PeopleRings people={[{ id: "northstar", value: 5, you: true }]} />
      <PeopleRings
        people={[
          { id: "northstar", value: 0, you: true },
          { id: "vesper", value: -12 },
        ]}
      />
      <PeopleRings people={crowd(60)} />
    </Row>
  ),
};
