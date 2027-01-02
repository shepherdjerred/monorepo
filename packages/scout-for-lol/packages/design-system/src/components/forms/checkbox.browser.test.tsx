import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { Checkbox } from "./checkbox.tsx";
import "#styles/index.css";

afterEach(cleanup);

describe("Checkbox", () => {
  test("is large enough to press", async () => {
    const screen = await render(<Checkbox aria-label="Change reports" />);
    const box = screen.getByRole("checkbox").element().getBoundingClientRect();

    // The smallest target the design audit accepts, on every page that has one.
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  });
});
