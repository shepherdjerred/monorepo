import type { Meta, StoryObj } from "@storybook/react-vite";
import { ImagePlus, X } from "lucide-react";
import type { ReactNode } from "react";
import { Chip } from "#src/components/surfaces/chip.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { AskBarFrame, AskSendButton } from "./ask-bar-frame.tsx";

const meta = {
  title: "Domain/AskBarFrame",
  component: AskBarFrame,
  tags: ["autodocs"],
  decorators: [
    (story) => (
      <div style={{ maxWidth: "47rem", paddingTop: "10rem" }}>{story()}</div>
    ),
  ],
} satisfies Meta<typeof AskBarFrame>;

export default meta;

type Story = StoryObj<typeof meta>;

function Field({
  text,
  disabled = false,
}: {
  text?: string;
  disabled?: boolean;
}) {
  return (
    <textarea
      className="scout-ask__input"
      aria-label="Question"
      placeholder="Ask a question about match data"
      rows={text === undefined || text.length < 80 ? 1 : 3}
      defaultValue={text}
      disabled={disabled}
    />
  );
}

const attach = (
  <Chip variant="ghost" aria-label="Attach an image">
    <ImagePlus size={20} aria-hidden="true" />
  </Chip>
);

const send = (
  <>
    {attach}
    <AskSendButton />
  </>
);

function stop() {
  return;
}

const long =
  "Who on the server wins most with Ahri in ranked games since November, and which of their duo partners shows up in most of those wins? Leave out anyone with fewer than ten games, and show how each of them did the month before that too.";

export const MultiLine: Story = {
  args: { children: <Field text={long} />, actions: send },
};

export const Streaming: Story = {
  args: {
    "aria-busy": true,
    children: <Field disabled />,
    actions: <AskSendButton onStop={stop} />,
  },
};

function Image({ name }: { name: string }) {
  return (
    <li>
      <Chip aria-label={`Remove ${name}`}>
        {name}
        <X size={16} aria-hidden="true" />
      </Chip>
    </li>
  );
}

function Images({ children }: { children: ReactNode }) {
  return (
    <ul
      aria-label="Attached images"
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "0.5rem",
        margin: 0,
        padding: 0,
        listStyle: "none",
      }}
    >
      {children}
    </ul>
  );
}

export const WithImages: Story = {
  args: {
    attachments: (
      <Images>
        <Image name="scoreboard.png" />
        <Image name="build.png" />
      </Images>
    ),
    children: <Field text="What went wrong here?" />,
    actions: send,
  },
};

export const WithMentions: Story = {
  args: {
    children: (
      <>
        <ul
          aria-label="People"
          style={{
            position: "absolute",
            bottom: "calc(100% + 0.5rem)",
            left: "1rem",
            zIndex: 2,
            display: "grid",
            gap: "0.25rem",
            margin: 0,
            padding: "0.5rem",
            listStyle: "none",
            borderRadius: "var(--scout-radius-panel)",
            background: "var(--scout-color-surface)",
            boxShadow: "var(--scout-shadow-float)",
          }}
        >
          {["RiverQuartz", "Rift Study Group"].map((name) => (
            <li key={name}>
              <Chip variant="ghost">{name}</Chip>
            </li>
          ))}
        </ul>
        <Field text="How is @Ri" />
      </>
    ),
    actions: send,
  },
};

export const Phone: Story = { ...WithImages, decorators: [phoneFrame] };
