import { expect, test } from "vitest";
import { conformanceProblems } from "@shepherdjerred/console-ui/testing";
import allowlist from "./conformance-allowlist.json" with { type: "json" };

// console-ui's per-app scan; Hub has burned conformance debt down to zero.
test("follows the console-ui vocabulary with zero allowlist entries", async () => {
  expect(allowlist).toEqual([]);
  expect(
    await conformanceProblems(import.meta.dirname, {
      also: ["../styles", "../modules"],
      requirePlatformShell: true,
    }),
  ).toEqual([]);
});
