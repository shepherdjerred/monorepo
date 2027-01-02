import {
  DiscordChannelIdSchema,
  type CompetitionQueueType,
} from "@scout-for-lol/data";
import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  handleFormSubmit,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { CompetitionFormValueSchema } from "#src/lib/form-schemas.ts";
import { queueOptionsForVariant } from "#src/lib/competitions/criteria-options.ts";
import { CompetitionFormFields } from "./competition-form-fields.tsx";
import {
  competitionFormOptions,
  EMPTY_STATE,
  type FormState,
} from "#src/lib/competitions/competition-form-defaults.ts";
import { CompetitionQueueFields } from "./competition-queue-fields.tsx";

const CHANNELS = [
  {
    id: DiscordChannelIdSchema.parse("1084396924348997666"),
    name: "league-reports",
  },
  {
    id: DiscordChannelIdSchema.parse("1084396924348997667"),
    name: "ranked-flex",
  },
];

const noop = () => {
  // Default args exist only so Storybook controls have a shape to show.
};

function QueuesHarness(props: {
  initial: CompetitionQueueType[];
  error: string | undefined;
}) {
  const [queues, setQueues] = useState(props.initial);
  return (
    <CompetitionQueueFields
      name="criteria.queues"
      value={queues}
      options={queueOptionsForVariant("MODERN")}
      error={props.error}
      onBlur={() => {
        // Blur only matters for touched-state validation in the real form.
      }}
      onChange={setQueues}
    />
  );
}

/**
 * `CompetitionFormFields` is a `withForm` composition, so it needs the same
 * form instance the real route builds — not props.
 */
function FormFieldsHarness(props: { locked: boolean; values: FormState }) {
  const form = useScoutForm({
    ...competitionFormOptions,
    defaultValues: props.values,
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: CompetitionFormValueSchema },
    onSubmit: () => {
      // Stories never create a competition.
    },
  });
  return (
    <form.AppForm>
      <form
        className="space-y-5"
        onSubmit={(event) => {
          handleFormSubmit(event, () => form.handleSubmit());
        }}
      >
        <CompetitionFormFields
          form={form}
          locked={props.locked}
          lockedSummary="December 9 to January 9 · Most wins · Ranked Flex · Open to everyone"
          channels={CHANNELS}
        />
      </form>
    </form.AppForm>
  );
}

const meta = {
  title: "Competition/Fields",
  component: CompetitionQueueFields,
  tags: ["autodocs"],
} satisfies Meta<typeof CompetitionQueueFields>;

export default meta;

type Story = StoryObj<typeof meta>;

const QUEUE_ARGS = {
  name: "criteria.queues",
  value: ["solo"],
  options: queueOptionsForVariant("MODERN"),
  error: undefined,
  onBlur: noop,
  onChange: noop,
} satisfies StoryObj<typeof meta>["args"];

export const QueueMultiselect: Story = {
  args: QUEUE_ARGS,
  render: () => <QueuesHarness initial={["solo"]} error={undefined} />,
};

export const FullFormFields: Story = {
  args: QUEUE_ARGS,
  render: () => (
    <FormFieldsHarness
      locked={false}
      values={{
        ...EMPTY_STATE,
        title: "Fall Ranked Solo/Duo climb",
        description:
          "Most Ranked Solo/Duo games played between the start and end of the split.",
        channelId: CHANNELS[0]?.id ?? "",
        analysisTimezone: "America/Los_Angeles",
        dates: {
          mode: "FIXED_DATES",
          startDate: "2026-09-14",
          endDate: "2026-10-26",
          seasonId: "",
        },
      }}
    />
  ),
};

export const LockedFormFields: Story = {
  args: QUEUE_ARGS,
  render: () => (
    <FormFieldsHarness
      locked={true}
      values={{
        ...EMPTY_STATE,
        title: "Flex five-stack marathon",
        description: "Most Ranked Flex wins while the split is running.",
        channelId: CHANNELS[1]?.id ?? "",
        analysisTimezone: "America/Los_Angeles",
        criteria: {
          criteriaType: "MOST_WINS_PLAYER",
          queues: ["flex"],
          aggregation: "MAX",
          championId: "",
          minGames: "10",
        },
      }}
    />
  ),
};
