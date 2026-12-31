import { useState } from "react";
import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { RadioCards } from "./radio-cards.tsx";
import "#styles/index.css";

const OPTIONS = [
  { value: "climb", label: "Biggest climb", detail: "Most LP gained" },
  { value: "wins", label: "Most wins" },
  { value: "rate", label: "Best win rate", disabled: true },
  { value: "champion", label: "One champion" },
] as const;

type Value = (typeof OPTIONS)[number]["value"];

function Form(props: { onSubmit: (value: string) => void }) {
  const [value, setValue] = useState<Value | undefined>(undefined);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const picked = data.get("how");
        if (typeof picked === "string") props.onSubmit(picked);
      }}
    >
      <RadioCards
        legend="How to win"
        name="how"
        required
        options={OPTIONS}
        value={value}
        onValueChange={setValue}
      />
      <button type="submit">Start it</button>
    </form>
  );
}

afterEach(async () => {
  await cleanup();
});

describe("RadioCards", () => {
  test("is one tab stop whose arrows move, pick and skip a disabled card", async () => {
    const screen = await render(<Form onSubmit={vi.fn()} />);
    const radio = (name: string) => screen.getByRole("radio", { name });
    await userEvent.tab();
    await expect.element(radio("Biggest climb")).toHaveFocus();
    await userEvent.keyboard(" ");
    await expect.element(radio("Biggest climb")).toBeChecked();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(radio("Most wins")).toBeChecked();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(radio("One champion")).toBeChecked();
    await userEvent.keyboard("{Tab}");
    await expect
      .element(screen.getByRole("button", { name: "Start it" }))
      .toHaveFocus();
  });

  test("names each radio, describes it, and submits the value", async () => {
    const onSubmit = vi.fn();
    const screen = await render(<Form onSubmit={onSubmit} />);
    await expect
      .element(screen.getByRole("group", { name: "How to win" }))
      .toBeInTheDocument();
    const climb = screen.getByRole("radio", { name: "Biggest climb" });
    await expect.element(climb).toHaveAccessibleDescription("Most LP gained");

    // Required and unpicked: the browser blocks the submit.
    await userEvent.click(screen.getByRole("button", { name: "Start it" }));
    expect(onSubmit).not.toHaveBeenCalled();

    // The whole card is the target, not only the words.
    await userEvent.click(climb, { position: { x: 16, y: 32 } });
    await userEvent.click(screen.getByRole("button", { name: "Start it" }));
    expect(onSubmit).toHaveBeenCalledWith("climb");
  });
});
