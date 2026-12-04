import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  parseCss,
  selectorsOf,
} from "@shepherdjerred/console-ui/testing/css.ts";
import tokens from "@shepherdjerred/console-ui/tokens.json" with { type: "json" };

/**
 * iOS Safari zooms the page when a text input under 16px takes focus. On
 * touch screens every console-ui text input reads at `--ui-text-touch`.
 */

const components = path.join(import.meta.dirname, "styles", "components");

const TEXT_INPUTS: Readonly<Record<string, readonly string[]>> = {
  "field.css": [".ui-field-control", ".ui-search-input"],
  "combobox.css": [".ui-combobox-search", ".ui-combobox-input"],
  "palette.css": [".ui-palette-search input"],
};

/** Selectors a `(pointer: coarse)` rule sets to the touch type size. */
async function touchSized(file: string): Promise<string[]> {
  const css = await Bun.file(path.join(components, file)).text();
  return parseCss(css)
    .filter(
      (block) =>
        block.context.some((at) => at.includes("(pointer: coarse)")) &&
        block.declarations.some(
          ({ property, value }) =>
            property === "font-size" && value === "var(--ui-text-touch)",
        ),
    )
    .flatMap((block) => selectorsOf(block));
}

describe("text inputs on touch screens", () => {
  test("the touch type size is 16px", () => {
    expect(tokens.scale["text-touch"]).toBe("16px");
  });

  test.each(Object.entries(TEXT_INPUTS))(
    "%s gives its text inputs the touch size on a coarse pointer",
    async (file, selectors) => {
      expect(await touchSized(file)).toEqual(
        expect.arrayContaining([...selectors]),
      );
    },
  );
});
