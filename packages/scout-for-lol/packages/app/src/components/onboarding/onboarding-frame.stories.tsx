import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@scout-for-lol/design-system/components/button";
import { OnboardingShell } from "./onboarding-shell.tsx";
import { OnboardingStepFrame } from "./onboarding-step-frame.tsx";
import { OnboardingConceptDiagram } from "./onboarding-concept-diagram.tsx";
import { OnboardingNoChannels } from "./onboarding-no-channels.tsx";

const meta = {
  title: "Onboarding/Frame",
  component: OnboardingShell,
  tags: ["autodocs"],
} satisfies Meta<typeof OnboardingShell>;

export default meta;

type Story = StoryObj<typeof meta>;

function noop(): void {
  // Story callbacks are deliberately inert.
}

export const Shell: Story = {
  args: {
    title: "Track your own account",
    onSkip: noop,
    children: (
      <p className="text-sm text-scout-subtle">
        The step body renders here — a form, a server list, or a summary card.
      </p>
    ),
  },
};

export const ShellWithoutSkip: Story = {
  args: {
    title: "You’re all set",
    children: (
      <Button variant="outline" onClick={noop}>
        Finish
      </Button>
    ),
  },
};

export const StepFrameWithChannels: Story = {
  args: { title: "unused", children: null },
  render: () => (
    <OnboardingStepFrame
      title="Set up a report"
      hasChannels
      onBack={noop}
      onSkip={noop}
    >
      <p className="text-sm text-scout-subtle">
        The report form renders here once Scout can see a postable channel.
      </p>
    </OnboardingStepFrame>
  ),
};

export const StepFrameWithoutChannels: Story = {
  args: { title: "unused", children: null },
  render: () => (
    <OnboardingStepFrame
      title="Start a competition"
      hasChannels={false}
      onBack={noop}
      onSkip={noop}
    >
      <p className="text-sm text-scout-subtle">
        Never rendered — the frame swaps in the no-channels back-out instead.
      </p>
    </OnboardingStepFrame>
  ),
};

export const ConceptDiagram: Story = {
  args: { title: "unused", children: null },
  render: () => <OnboardingConceptDiagram />,
};

export const NoChannels: Story = {
  args: { title: "unused", children: null },
  render: () => <OnboardingNoChannels onBack={noop} />,
};
