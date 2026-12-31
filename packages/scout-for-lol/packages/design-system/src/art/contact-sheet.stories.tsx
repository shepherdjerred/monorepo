import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { crowd, lastTen, server } from "./art.fixtures.ts";
import { CompassStar } from "./compass-star.tsx";
import { GamesRing, PeopleRings, ProgressRing, TimeRing } from "./rings.tsx";
import * as stages from "./stage.stories.tsx";
import { ArtStage } from "./stage.tsx";

const meta = {
  title: "Art/ContactSheet",
  parameters: { controls: { disable: true } },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const heroes = [
  { name: "front page", story: stages.FrontPage },
  { name: "home", story: stages.Home },
  { name: "friends", story: stages.Friends },
  { name: "server", story: stages.Server },
  { name: "what's new", story: stages.WhatsNew },
  { name: "no friends", story: stages.FriendsEmpty },
];

function Shelf({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "1.75rem",
        padding: "1.5rem 2rem",
        borderRadius: "var(--scout-radius-panel)",
        background: "var(--scout-color-surface)",
      }}
    >
      {children}
    </div>
  );
}

/** Every piece at once, to compare a theme or a change at a glance. */
export const Everything: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "1.75rem" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 60rem), 1fr))",
          gap: "1.75rem",
        }}
      >
        {heroes.map(({ name, story: { args } }) => (
          <ArtStage key={name} art={args?.art} style={args?.style}>
            {args?.children}
          </ArtStage>
        ))}
      </div>
      <Shelf>
        <TimeRing elapsed={22} total={31} you />
        <ProgressRing value={3} total={10} you />
        <ProgressRing value={2} total={3} />
        <GamesRing results={lastTen} you />
        <GamesRing results={["win", "loss", "open"]} you />
        <CompassStar />
        <CompassStar quiet />
        <PeopleRings people={server} size="card" />
        <ProgressRing value={16} total={24} you size="feature" />
        <CompassStar size="avatar" />
        <CompassStar size="avatar" working />
        <ProgressRing value={7} total={10} you size="row" />
        <ProgressRing value={5} total={12} size="row" />
        <GamesRing results={lastTen} you size="row" />
        <GamesRing results={["win", "loss", "open"]} size="row" />
      </Shelf>
      <Shelf>
        <ProgressRing value={0} total={10} you />
        <ProgressRing value={172} total={173} you />
        <ProgressRing value={10} total={10} you />
        <TimeRing elapsed={300} total={365} you />
        <GamesRing results={[]} you />
        <PeopleRings people={[]} size="feature" />
        <PeopleRings
          people={[{ id: "a", value: 5, you: true }]}
          size="feature"
        />
        <PeopleRings people={crowd(60)} size="feature" />
      </Shelf>
    </div>
  ),
};
