import type { Meta, StoryObj } from "@storybook/react-vite";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { FaceStack } from "./face-stack.tsx";
import { SentenceRow } from "./sentence-row.tsx";

const people = [
  { name: "RiverQuartz" },
  { name: "Northstar", you: true },
  { name: "TidalWren" },
  { name: "Oakheart" },
  { name: "Vesper" },
];

const meta = {
  title: "Domain/FaceStack",
  component: FaceStack,
  tags: ["autodocs"],
  args: { people: people.slice(0, 4) },
  decorators: [
    (story) => <Panel style={{ maxWidth: "40rem" }}>{story()}</Panel>,
  ],
} satisfies Meta<typeof FaceStack>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithMore: Story = { args: { people, total: 14 } };

export const Empty: Story = {
  render: () => (
    <SentenceRow
      sentence={<b>#new-channel</b>}
      detail="No players yet"
      trailing={<FaceStack people={[]} />}
    />
  ),
};

export const LongName: Story = {
  render: () => (
    <SentenceRow
      sentence={<b>Asummonerschannelmuchtoolongtofitononeline</b>}
      detail="14 players, every game"
      trailing={<FaceStack people={people} total={14} />}
    />
  ),
};

/** A stack is not a control, so there is nothing to disable: one person. */
export const OnePerson: Story = { args: { people: people.slice(0, 1) } };

export const Phone: Story = { ...LongName, decorators: [phoneFrame] };
