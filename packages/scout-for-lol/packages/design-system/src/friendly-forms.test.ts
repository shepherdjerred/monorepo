import { describe, expect, test } from "vitest";

/**
 * Pages that have not been redesigned share these fields and dialogs, and their
 * pictures are compared. So the new look must never match without opting in.
 */
describe("the opt-in forms in forms.css", () => {
  test("every rule needs .scout-friendly", async () => {
    const sheet = await Bun.file(
      new URL("../styles/forms.css", import.meta.url),
    ).text();
    const selectors = sheet
      .replaceAll(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .map((block) => block.split("{").at(-2)?.trim())
      .filter((selector) => selector !== undefined && selector !== "")
      .filter((selector) => !selector?.startsWith("@"));
    expect(selectors.length).toBeGreaterThan(10);
    for (const selector of selectors) {
      expect(selector).toContain(":is(.scout-friendly, .scout-friendly *)");
    }
  });
});
