import { conformanceProblems } from "@shepherdjerred/console-ui/testing";
import { expect, test } from "vitest";

test("Merge follows the console-ui vocabulary", async () => {
  expect(await conformanceProblems(import.meta.dirname)).toEqual([]);
});
