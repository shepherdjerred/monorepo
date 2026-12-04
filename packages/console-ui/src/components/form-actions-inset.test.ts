import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  isStyleRule,
  parseCss,
  selectorsOf,
} from "@shepherdjerred/console-ui/testing/css.ts";

const formLayout = path.join(
  import.meta.dirname,
  "..",
  "styles",
  "components",
  "form-layout.css",
);

describe("FormActions inside padded content", () => {
  test("drops its side gutter in a dialog body, a padded section body, a disclosure body, a timeline item or .ui-inset", async () => {
    const blocks = parseCss(await Bun.file(formLayout).text()).filter((block) =>
      isStyleRule(block),
    );
    const inset = blocks.find((block) =>
      selectorsOf(block).some(
        (selector) =>
          selector.endsWith(".ui-form-actions") && selector.includes(":is("),
      ),
    );
    if (inset === undefined) {
      throw new Error("No inset rule for .ui-form-actions");
    }
    const selector = selectorsOf(inset).join(" ");
    for (const container of [
      ".ui-dialog-body",
      ".ui-section-body",
      ".ui-disclosure-body",
      ".ui-timeline-body",
      ".ui-inset",
    ]) {
      expect(selector).toContain(container);
    }
    expect(inset.declarations).toContainEqual(
      expect.objectContaining({ property: "padding-inline", value: "0" }),
    );
  });
});
