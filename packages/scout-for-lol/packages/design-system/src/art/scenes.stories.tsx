import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  crowd,
  friends,
  lastTen,
  places,
  rarelyPlaying,
  visitors,
} from "./art.fixtures.ts";
import { GamesRing } from "./rings.tsx";
import { ContourMap } from "./land.tsx";
import { QuietRings, SkyOverLand, StarTrails } from "./sky.tsx";

const meta = {
  title: "Art/Scenes",
  component: StarTrails,
  tags: ["autodocs"],
  args: { people: friends },
  decorators: [
    (story) => (
      <div
        style={{ height: "21.25rem", background: "var(--scout-color-surface)" }}
      >
        {story()}
      </div>
    ),
  ],
} satisfies Meta<typeof StarTrails>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Trails: Story = {};

export const TrailsNobody: Story = { args: { people: [] } };

export const TrailsCrowd: Story = { args: { people: crowd(400) } };

export const TrailsAroundARing: Story = {
  args: {
    people: [],
    centre: <GamesRing results={lastTen} you size="fill" />,
  },
};

/** The ring is in the middle, and your one trail still shows outside it. */
export const TrailsAroundACentredRing: Story = {
  args: {
    layout: "centre",
    people: rarelyPlaying,
    centre: <GamesRing results={lastTen} size="fill" />,
  },
};

export const TrailsWin: Story = {
  args: {
    layout: "centre",
    wins: 3,
    people: [{ id: "quillon", value: 3 }],
  },
};

export const Sky: Story = { render: () => <SkyOverLand people={visitors} /> };

export const Contours: Story = { render: () => <ContourMap places={places} /> };

/** The public page header only: a second highlighted rise, with no star. */
export const ContoursWithCrest: Story = {
  render: () => (
    <ContourMap
      places={[
        { id: "scout", value: 3, found: true },
        { id: "east", value: 3, crest: true },
        { id: "south", value: 2 },
      ]}
    />
  ),
};

export const ContoursAroundWords: Story = {
  render: () => <ContourMap places={places} layout="centre" />,
};

export const ContoursNothingFound: Story = {
  render: () => <ContourMap layout="centre" />,
};

export const ContoursManyPlaces: Story = {
  render: () => (
    <ContourMap
      places={Array.from({ length: 173 }, (_, index) => ({
        id: String(index),
        value: 173 - index,
        found: index === 9,
      }))}
    />
  ),
};

export const Quiet: Story = { render: () => <QuietRings /> };
