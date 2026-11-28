import { expect, test } from "vitest";
import { maintenanceKind, maintenanceSource } from "#lib/ci/maintenance.ts";
import { ciFixture } from "./fixtures.ts";

test.each([
  "release-notes",
  "ci-images",
  "superseded",
  "workspace-seeds",
  "workspace-golden",
  "workspace-golden-ram",
])("classifies only explicit main manual maintenance (%s)", (kind) => {
  const pipeline = ciFixture().pipeline;
  if (pipeline === null) throw new Error("Missing fixture");
  pipeline.workflows = [{ name: `maintenance-${kind}`, state: "success" }];
  expect(maintenanceKind(pipeline)).toBeNull();
  pipeline.event = "manual";
  pipeline.branch = "main";
  expect(maintenanceKind(pipeline)).toBe(kind);
  pipeline.branch = "feature";
  expect(maintenanceKind(pipeline)).toBeNull();
});
test("reports the declared source a pinned run built, not the tip Woodpecker recorded (#21090)", () => {
  const pipeline = ciFixture().pipeline;
  if (pipeline === null) throw new Error("Missing fixture");
  const tip = "e8471e9e22be34c8d2ee8ff2166005330f09cd86";
  const verified = "133b0528fd1a25ca4e5c4c9bd698f15f69eb79d8";
  pipeline.commit = tip;
  pipeline.variables = {
    CI_MAINTENANCE_KIND: "ci-images",
    CI_MAINTENANCE_SOURCE: verified,
  };
  expect(maintenanceSource(pipeline, "ci-images")).toBe(verified);
  // A superseded request ran no work at the tip.
  expect(maintenanceSource(pipeline, "superseded")).toBe(tip);
  // An operator's manual run without a declared source builds the tip.
  pipeline.variables = { CI_MAINTENANCE_KIND: "ci-images" };
  expect(maintenanceSource(pipeline, "ci-images")).toBe(tip);
  delete pipeline.variables;
  expect(maintenanceSource(pipeline, "ci-images")).toBe(tip);
});
test("normal manual recovery stays a verification pipeline", () => {
  const pipeline = ciFixture().pipeline;
  if (pipeline === null) throw new Error("Missing fixture");
  pipeline.event = "manual";
  pipeline.branch = "main";
  expect(maintenanceKind(pipeline)).toBeNull();
});
