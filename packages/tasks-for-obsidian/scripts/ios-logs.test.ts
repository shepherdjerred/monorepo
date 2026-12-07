import { expect, test } from "vitest";
import { outputPath } from "./ios-logs-core.ts";

test("defaults to the established device log", () => {
  expect(outputPath()).toBe("/tmp/device.log");
});

test("returns an explicit output path unchanged", () => {
  expect(outputPath("/tmp/custom.log")).toBe("/tmp/custom.log");
});
