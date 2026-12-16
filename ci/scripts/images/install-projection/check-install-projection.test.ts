import { expect, test } from "vitest";
import {
  dockerfileInstalls,
  projectedImageInstalls,
} from "./check-install-projection.ts";

test("discovers both Temporal development and production installs", async () => {
  const images = await projectedImageInstalls(
    new URL("../../../..", import.meta.url).pathname,
  );
  expect(
    images.find((image) => image.dockerfile === "packages/temporal/Dockerfile")
      ?.installs,
  ).toEqual([
    [
      "--frozen-lockfile",
      "--filter",
      "@shepherdjerred/temporal",
      "--filter",
      "@homelab/cdk8s",
      "--filter",
      "@shepherdjerred/toolkit",
    ],
    [
      "--frozen-lockfile",
      "--production",
      "--filter",
      "@shepherdjerred/temporal",
    ],
  ]);
});

test("refuses unsupported install prefixes instead of silently missing a stage", () => {
  expect(() =>
    dockerfileInstalls("RUN NODE_ENV=production bun install --frozen-lockfile"),
  ).toThrow("unsupported projected install command");
});
