import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { AskBarFrame, AskSendButton } from "./ask/ask-bar-frame.tsx";
import { AskBar } from "./ask/ask-bar.tsx";
import { WarningBanner } from "./page/warning-banner.tsx";
import { ProgressBar } from "./profile/progress-bar.tsx";
import { FaceStack } from "./rows/face-stack.tsx";
import "#styles/index.css";

afterEach(async () => {
  await cleanup();
});

describe("AskBar", () => {
  test("submits the trimmed text with Enter or the button, never blank", async () => {
    const onSubmit = vi.fn();
    const screen = await render(<AskBar label="Ask" onSubmit={onSubmit} />);
    const input = screen.getByRole("textbox", { name: "Ask" });
    await userEvent.type(input, "   {Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.type(input, "best duo  {Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit.mock.calls).toEqual([["best duo"], ["best duo"]]);
  });

  test("a suggestion submits itself", async () => {
    const onSubmit = vi.fn();
    const screen = await render(
      <AskBar
        label="Ask"
        onSubmit={onSubmit}
        suggestions={["Our best five"]}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Our best five" }),
    );
    expect(onSubmit).toHaveBeenCalledWith("Our best five");
  });
});

describe("AskBarFrame", () => {
  test("Stop stops without sending, and nothing clips a list above", async () => {
    const onStop = vi.fn();
    const onSubmit = vi.fn();
    const screen = await render(
      <AskBarFrame
        onSubmit={onSubmit}
        actions={<AskSendButton onStop={onStop} />}
      >
        <textarea className="scout-ask__input" aria-label="Question" />
      </AskBarFrame>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
    const frame = document.querySelector(".scout-ask__bar");
    if (frame === null) throw new Error("No frame");
    expect(getComputedStyle(frame).overflow).toBe("visible");
    expect(getComputedStyle(frame).position).toBe("relative");
  });
});

describe("FaceStack and ProgressBar", () => {
  test("says who is in the stack and how many more", async () => {
    const screen = await render(
      <FaceStack
        max={2}
        total={9}
        people={[{ name: "River" }, { name: "Tidal" }, { name: "Vesper" }]}
      />,
    );
    await expect
      .element(screen.getByRole("img", { name: "River, Tidal and 7 more" }))
      .toBeInTheDocument();
    expect(document.querySelector(".scout-face-stack__more")?.textContent).toBe(
      "+7",
    );
  });

  test("names the progress bar and describes its figure", async () => {
    const screen = await render(
      <ProgressBar label="Wins" value={2} max={3} valueText="2 of 3" />,
    );
    const bar = screen.getByRole("progressbar", { name: "Wins" });
    await expect.element(bar).toHaveAttribute("value", "2");
    await expect.element(bar).toHaveAccessibleDescription("2 of 3");
  });
});

describe("WarningBanner", () => {
  test("is an alert named by its title, with no stripe", async () => {
    const screen = await render(
      <WarningBanner title="Scout can't post" detail="3 posts failed." />,
    );
    await expect
      .element(screen.getByRole("alert", { name: "Scout can't post" }))
      .toBeInTheDocument();
    const banner = document.querySelector(".scout-warning-banner");
    if (banner === null) throw new Error("No banner");
    expect(getComputedStyle(banner).borderLeftWidth).toBe("0px");
  });
});
