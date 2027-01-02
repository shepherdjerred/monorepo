import type { Meta, StoryObj } from "@storybook/react-vite";
import { Loaded } from "@shepherdjerred/loaded";
import {
  CHANNELS,
  competition,
  detail,
  GUILD_ID,
  ORGANIZER,
  PEOPLE,
  READ_ONLY,
  seedPlayers,
  seedViewer,
} from "#src/lib/storybook/competition-seeds.ts";
import {
  CompetitionCreatePage,
  CompetitionEditForm,
} from "#src/routes/competitions/competition-form.tsx";

const noop = () => {
  // Stories have nowhere to go.
};

const meta = {
  title: "Competition/Form pages",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

function newPage(
  channels: Loaded<typeof CHANNELS>,
  permissions = ORGANIZER,
): Story {
  return {
    parameters: { seedQueries: [seedViewer(permissions), seedPlayers] },
    render: () => (
      <CompetitionCreatePage
        guildId={GUILD_ID}
        channels={channels}
        onRetryDependencies={noop}
        onCreated={noop}
      />
    ),
  };
}

export const New: Story = newPage(Loaded.done(CHANNELS));
export const NewOneChannel: Story = newPage(Loaded.done(CHANNELS.slice(0, 1)));
export const NewWithoutInvite: Story = newPage(Loaded.done(CHANNELS), [
  ...READ_ONLY,
]);
export const NewNoChannels: Story = newPage(Loaded.done([]));
export const NewLoading: Story = newPage(Loaded.loading());

function edit(status: "DRAFT" | "ACTIVE"): Story {
  return {
    parameters: { seedQueries: [seedViewer(ORGANIZER)] },
    render: () => (
      <CompetitionEditForm
        guildId={GUILD_ID}
        competitionId={competition(31).id}
        existing={detail(
          competition(31, {
            status,
            criteria: {
              type: "HIGHEST_RANK",
              queues: ["solo", "flex"],
              aggregation: "SUM",
            },
          }),
          PEOPLE.map((person) => person.name),
        )}
        existingError={null}
        onRetryExisting={noop}
        channels={CHANNELS}
        channelAvailability={{ status: "ready" }}
        onRetryChannels={noop}
      />
    ),
  };
}

export const EditStarted: Story = edit("ACTIVE");
export const EditNotStarted: Story = edit("DRAFT");
