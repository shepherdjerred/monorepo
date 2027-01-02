import { expect, test } from "vitest";
import INGEST_CONTRACT from "#contracts/ingest-v1.json" with { type: "json" };
import { featureLabel } from "./labels.ts";

test("every feature action in the contract has a plain name", () => {
  const labels = INGEST_CONTRACT.featureActions.map(({ feature, action }) =>
    featureLabel(feature, action),
  );
  expect(new Set(labels).size).toBe(labels.length);
});
