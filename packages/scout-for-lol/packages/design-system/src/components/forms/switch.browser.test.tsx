import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { Switch } from "./switch.tsx";
import "#styles/index.css";

afterEach(cleanup);

/** How far the thumb's middle sits from the switch's, up and down. */
function offCentre(control: Element) {
  const thumb = control.querySelector(".scout-switch__thumb");
  if (thumb === null) throw new Error("the switch has no thumb");
  const outer = control.getBoundingClientRect();
  const inner = thumb.getBoundingClientRect();
  return Math.abs(outer.top + outer.height / 2 - inner.top - inner.height / 2);
}

describe("Switch", () => {
  test("is large enough to press, with its thumb centred off and on", async () => {
    const screen = await render(<Switch aria-label="Post on a schedule" />);
    const control = screen.getByRole("switch");
    const box = control.element().getBoundingClientRect();

    // The smallest target the design audit accepts, on every page that has one.
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
    expect(offCentre(control.element())).toBeLessThanOrEqual(0.5);

    await userEvent.click(control);
    await expect.element(control).toBeChecked();
    expect(offCentre(control.element())).toBeLessThanOrEqual(0.5);
  });
});
