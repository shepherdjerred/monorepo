import { App, Chart } from "cdk8s";
import { expect, test } from "vitest";
import {
  deliveryImageRefreshSignerEnvironment,
  deliveryImageRefreshRegistryReaderEnvironment,
} from "./image-refresh-signer.ts";

test("image refresh signer uses its own required secret only when registered", () => {
  const chart = new Chart(new App(), "image-refresh-signer-test");
  const activation = { image: "delivery", serviceItemId: "service" };
  expect(deliveryImageRefreshSignerEnvironment(chart, activation)).toEqual({});
  const projected = deliveryImageRefreshSignerEnvironment(chart, {
    ...activation,
    imageRefreshSignerItemId: "test-image-refresh-signer",
  });
  expect(Object.keys(projected)).toEqual([
    "DELIVERY_IMAGE_REFRESH_SIGNING_KEY",
  ]);
  const rendered = JSON.stringify(chart.toJson());
  expect(rendered).toContain("test-image-refresh-signer");
  expect(rendered).not.toContain('"optional":true');
});

test("registry pull reader is a separate required secret and absent until registered", () => {
  const chart = new Chart(new App(), "image-refresh-reader-test");
  const activation = { image: "delivery", serviceItemId: "service" };
  expect(
    deliveryImageRefreshRegistryReaderEnvironment(chart, activation),
  ).toEqual({});
  const projected = deliveryImageRefreshRegistryReaderEnvironment(chart, {
    ...activation,
    imageRefreshRegistryReaderItemId: "test-pull-only",
  });
  expect(Object.keys(projected)).toEqual([
    "DELIVERY_IMAGE_REFRESH_REGISTRY_USERNAME",
    "DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN",
  ]);
  expect(JSON.stringify(chart.toJson())).toContain("test-pull-only");
  expect(JSON.stringify(chart.toJson())).not.toContain('"optional":true');
});
