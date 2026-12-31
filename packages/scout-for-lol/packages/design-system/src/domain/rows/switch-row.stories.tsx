import type { Meta, StoryObj } from "@storybook/react-vite";
import { BarChart3, Hash } from "lucide-react";
import { useState } from "react";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { PersonInitial } from "#src/domain/profile/person-initial.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { RowIcon } from "./row-icon.tsx";
import { SwitchRow, type SwitchRowProps } from "./switch-row.tsx";

function Stateful(props: SwitchRowProps) {
  const [checked, setChecked] = useState(props.checked);
  return (
    <SwitchRow {...props} checked={checked} onCheckedChange={setChecked} />
  );
}

const meta = {
  title: "Domain/SwitchRow",
  component: SwitchRow,
  tags: ["autodocs"],
  args: {
    leading: (
      <RowIcon>
        <BarChart3 size={18} />
      </RowIcon>
    ),
    label: "Save my games",
    detail: "Since 4 December",
    checked: true,
    onCheckedChange: () => {
      return;
    },
  },
  render: (args) => <Stateful {...args} />,
  decorators: [
    (story) => <Panel style={{ maxWidth: "40rem" }}>{story()}</Panel>,
  ],
} satisfies Meta<typeof SwitchRow>;

export default meta;

type Story = StoryObj<typeof meta>;

export const On: Story = {};

export const Off: Story = {
  args: {
    leading: <PersonInitial name="Finch" />,
    label: "Finch",
    detail: "5 games together",
    checked: false,
  },
};

export const LongName: Story = {
  args: {
    label: "Asummonerwithanamemuchtoolongtofitononelineofanyrow",
    detail: "Mondays at 6 PM in #a-channel-with-a-very-long-name-indeed",
  },
};

export const Empty: Story = { args: { detail: undefined, leading: undefined } };

export const Disabled: Story = { args: { disabled: true } };

export const ErrorState: Story = {
  args: {
    leading: (
      <RowIcon>
        <Hash size={18} />
      </RowIcon>
    ),
    label: "Post my games",
    detail: "#match-reports",
    error: "Could not save. Try again.",
  },
};

export const Phone: Story = { decorators: [phoneFrame] };
