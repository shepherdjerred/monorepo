import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { MultiSelect, type MultiSelectProps } from "./multi-select.tsx";

const groups = [
  {
    label: "Friends",
    options: ["RiverQuartz", "TidalWren", "Oakheart", "Vesper"].map((name) => ({
      value: name,
      label: name,
    })),
  },
  {
    label: "Or a whole server",
    options: [
      { value: "rift", label: "Rift Study Group", meta: "14 players" },
      { value: "scrims", label: "Midnight Scrims", meta: "8 players" },
      {
        value: "club",
        label: "Book Club",
        meta: "No players",
        disabled: true,
      },
    ],
  },
];

const manyOptions = [
  {
    options: Array.from({ length: 320 }, (_, index) => ({
      value: String(index),
      label: `channel-${String(index).padStart(3, "0")}`,
    })),
  },
];

function Stateful(props: MultiSelectProps) {
  const [value, setValue] = useState(props.value);
  return <MultiSelect {...props} value={value} onValueChange={setValue} />;
}

const meta = {
  title: "Components/Forms/MultiSelect",
  component: MultiSelect,
  tags: ["autodocs"],
  args: {
    label: "Who's in",
    placeholder: "Pick people",
    groups,
    value: ["RiverQuartz", "TidalWren"],
    onValueChange: () => {
      return;
    },
  },
  render: (args) => <Stateful {...args} />,
  decorators: [
    (story) => <Panel style={{ maxWidth: "26rem" }}>{story()}</Panel>,
  ],
} satisfies Meta<typeof MultiSelect>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = { args: { value: [] } };

export const NoOptions: Story = {
  args: { value: [], groups: [], emptyText: "No channels" },
};

export const Loading: Story = {
  args: { value: [], groups: [], isLoading: true },
};

export const ManyOptions: Story = {
  args: {
    label: "Post in",
    placeholder: "Pick channels",
    groups: manyOptions,
    value: ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"],
  },
};

export const LongName: Story = {
  args: {
    groups: [
      {
        label: "Channels",
        options: [
          {
            value: "long",
            label: "a-channel-with-a-name-that-goes-on-and-on-past-the-edge",
            meta: "Already posting",
          },
        ],
      },
    ],
    value: ["long"],
  },
};

export const LongNamePhone: Story = {
  ...LongName,
  decorators: [phoneFrame],
};

export const Disabled: Story = { args: { disabled: true } };

export const ErrorState: Story = {
  args: { value: [], error: "Pick at least one person." },
};

export const Phone: Story = { decorators: [phoneFrame] };
