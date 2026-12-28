import { expect, test } from "vitest";
import { browserActions, copyLiterals } from "./action-copy.ts";

test("copy is a set of static multiword values", () => {
  const source = [
    'import "first module";',
    'export * from "second module";',
    'const deferred = import("lazy module");',
    'const old = require("older module");',
    '// "Stop following" survives here as a comment.',
    'type Status = "Previous status";',
    'const labels = { "Example key": "Keep for good", short: "Set it" };',
    'const button = <Button label="Keep for good" />;',
    'const single = "Permanent";',
    "const fixed = `Keep just for now`;",
    "const changed = `Keep for ${days}`;",
    "const translated = t`Translated label`;",
  ];
  expect(copyLiterals("labels.tsx", source.join("\n"))).toEqual(
    new Set(["Keep for good", "Keep just for now"]),
  );
});

test("actions point to the containing test declaration in source order", () => {
  const source = `test.describe("Requests", () => {
    test("changes a request", async ({ page }) => {
      await page.getByRole("button", { name: "Stop following" }).click();
      await sheet
        .getByRole("radio", { name: /^Keep just for now/u })
        .check();
    });
    test("keeps a request", async function () {
      await row.getByRole("button", { name: /Keep for good/u }).click();
    });
  });`;
  expect(browserActions("requests.spec.ts", source)).toEqual([
    { label: "Stop following", line: 2, prefix: false },
    { label: "Keep just for now", line: 2, prefix: true },
    { label: "Keep for good", line: 8, prefix: false },
  ]);
});

test("helpers, assertions, optional actions and ambiguous names are ignored", () => {
  const source = `
    async function helper() {
      await row.getByRole("button", { name: "Keep for good" }).click();
    }
    test("unavailable", async () => {
      // await page.getByRole("button", { name: "Keep for good" }).click();
      await expect(page.getByRole("button", { name: "Keep for good" })).toHaveCount(0);
      await page.getByRole("button", { name: "Keep for good" }).click({ trial: true });
      await page.getByRole("button", { name: "Keep for good" }).first().click();
      await page?.getByRole("button", { name: "Keep for good" }).click();
      await page.getByRole("button", { name: "Keep for good", ...other }).click();
      await page.getByRole("button", { name: "Keep for good", name: replacement }).click();
      await page.getByRole("button", { name: labels.keep }).click();
      await page.getByRole("button", { name: /^Keep .+ now/u }).click();
      await page.getByRole("button", { name: /Keep for good/iu }).click();
    });
  `;
  expect(browserActions("requests.spec.ts", source)).toEqual([]);
});
