import { expect, test } from "vitest";
import { useFakeFlagSource } from "./flag-source.test-support.ts";
import { deliveryArtifactRetentionConfig } from "./delivery-artifact-retention.ts";

const source = useFakeFlagSource();

function deleteFlags() {
  source.get.mockImplementation((names) =>
    Promise.resolve({ value: names.key === "mode" ? "delete" : 7 }),
  );
}

test("absent flags report only, with bounded caps", async () => {
  expect(await deliveryArtifactRetentionConfig(source.create)).toEqual({
    mode: "report",
    maxDeletes: 500,
    maxDeleteBytes: 50_000_000_000,
    provenance: {
      mode: "default",
      maxDeletes: "default",
      maxDeleteBytes: "default",
    },
  });
  expect(source.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      targetingKey: "delivery-artifact-retention-prod",
      requireFreshSnapshot: true,
    }),
  );
});

test("the flags decide the mode and both caps", async () => {
  deleteFlags();
  expect(await deliveryArtifactRetentionConfig(source.create)).toMatchObject({
    mode: "delete",
    maxDeletes: 7,
    maxDeleteBytes: 7,
  });
});

test("an unavailable Flags snapshot reports whatever a cache says", async () => {
  source.create.mockImplementation((options) => ({
    name: "flag",
    get: (names) => {
      options.onUnavailable?.(names.flag);
      return Promise.resolve({ value: names.key === "mode" ? "delete" : 7 });
    },
  }));
  const policy = await deliveryArtifactRetentionConfig(source.create);
  expect(policy.mode).toBe("report");
});

test("a failing Flags read reports", async () => {
  source.get.mockImplementation((names) =>
    names.key === "maxDeletes"
      ? Promise.reject(new Error("flags are down"))
      : Promise.resolve({ value: names.key === "mode" ? "delete" : 7 }),
  );
  const policy = await deliveryArtifactRetentionConfig(source.create);
  expect(policy.mode).toBe("report");
});
