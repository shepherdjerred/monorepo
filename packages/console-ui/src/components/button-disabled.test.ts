import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  isStyleRule,
  parseCss,
  selectorsOf,
} from "@shepherdjerred/console-ui/testing/css.ts";

const stylesheet = path.join(
  import.meta.dirname,
  "..",
  "styles",
  "components",
  "button.css",
);

/** The declarations of the last rule whose selector list is exactly `selectors`. */
async function declarationsOf(selectors: readonly string[]) {
  const blocks = parseCss(await Bun.file(stylesheet).text()).filter(
    (block) =>
      isStyleRule(block) &&
      JSON.stringify(selectorsOf(block)) === JSON.stringify(selectors),
  );
  const block = blocks.at(-1);
  if (block === undefined)
    throw new Error(`No rule for ${selectors.join(", ")}`);
  return Object.fromEntries(
    block.declarations.map(({ property, value }) => [property, value]),
  );
}

describe("a disabled button", () => {
  test("drops its fill, edge and variant colour instead of fading, so it never reads as live", async () => {
    const disabled = await declarationsOf([
      ".ui-btn:disabled",
      ".ui-btn[data-disabled]",
    ]);
    expect(disabled).toMatchObject({
      background: "var(--ui-head)",
      color: "var(--ui-muted)",
      "box-shadow": "none",
      opacity: "1",
    });
  });

  test("comes after the variants, so a disabled primary or danger button loses them", async () => {
    const css = await Bun.file(stylesheet).text();
    const disabledAt = css.indexOf(".ui-btn:disabled");
    for (const variant of ["primary", "danger"])
      expect(css.indexOf(`.ui-btn[data-variant="${variant}"]`)).toBeLessThan(
        disabledAt,
      );
  });
});
