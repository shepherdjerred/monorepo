import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  isStyleRule,
  parseCss,
  selectorsOf,
} from "@shepherdjerred/console-ui/testing/css.ts";

const styles = path.join(import.meta.dirname, "..", "styles");

describe("inset content", () => {
  test("drops the side gutter of a description list, banner or disclosure inside padded content", async () => {
    const blocks = parseCss(
      await Bun.file(path.join(styles, "components", "inset.css")).text(),
    ).filter((block) => isStyleRule(block));
    const gutterless = blocks.find((block) =>
      selectorsOf(block).some((selector) => selector.includes(".ui-dl")),
    );
    if (gutterless === undefined) throw new Error("No inset rule for .ui-dl");
    expect(selectorsOf(gutterless).join(" ")).toMatch(
      /\.ui-section-body.*\.ui-disclosure-body.*\.ui-inset/u,
    );
    expect(gutterless.declarations).toContainEqual(
      expect.objectContaining({ property: "padding-inline", value: "0" }),
    );
  });

  test("drops FormActions' side gutter in padded content, a dialog body or a timeline item", async () => {
    const blocks = parseCss(
      await Bun.file(path.join(styles, "components", "inset.css")).text(),
    ).filter((block) => isStyleRule(block));
    const flush = blocks.find((block) =>
      selectorsOf(block).some((selector) =>
        selector.endsWith(".ui-form-actions"),
      ),
    );
    if (flush === undefined) {
      throw new Error("No inset rule for .ui-form-actions");
    }
    const selector = selectorsOf(flush).join(" ");
    for (const container of [
      ".ui-section-body",
      ".ui-disclosure-body",
      ".ui-inset",
      ".ui-dialog-body",
      ".ui-timeline-body",
    ]) {
      expect(selector).toContain(container);
    }
    expect(flush.declarations).toContainEqual(
      expect.objectContaining({ property: "padding-inline", value: "0" }),
    );
  });

  test("loads after the pieces it adjusts, so it wins at equal specificity", async () => {
    const index = await Bun.file(path.join(styles, "index.css")).text();
    const inset = index.indexOf("components/inset.css");
    for (const piece of ["description-list", "banner", "disclosure"])
      expect(index.indexOf(`components/${piece}.css`)).toBeLessThan(inset);
  });
});
