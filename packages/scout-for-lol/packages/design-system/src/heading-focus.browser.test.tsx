import { userEvent } from "vitest/browser";
import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import "#styles/index.css";

afterEach(async () => {
  await cleanup();
});

function focused(name: string): string {
  const element = document.querySelector<HTMLElement>(name);
  if (element === null) throw new Error(`Nothing matches ${name}`);
  element.focus();
  expect(document.activeElement).toBe(element);
  return getComputedStyle(element).outlineStyle;
}

test("a heading the page focuses has no ring, and controls keep theirs", async () => {
  const screen = await render(
    <main>
      <h1 tabIndex={-1}>Hi, Northstar</h1>
      <a href="#next">Next</a>
      <button type="button">Go</button>
      <input aria-label="Name" />
    </main>,
  );
  expect(focused("h1")).toBe("none");
  await expect.element(screen.getByRole("heading")).toHaveFocus();
  for (const control of ["a", "button", "input"]) {
    await userEvent.tab();
    const active = document.activeElement;
    if (active === null) throw new Error("Nothing has focus");
    expect(active.tagName.toLowerCase()).toBe(control);
    expect(getComputedStyle(active).outlineStyle).toBe("solid");
  }
});
