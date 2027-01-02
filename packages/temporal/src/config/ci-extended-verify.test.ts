import { expect, test } from "vitest";
import { useFakeFlagSource } from "./flag-source.test-support.ts";
import { ciExtendedVerifyEnabled } from "./ci-extended-verify.ts";

const source = useFakeFlagSource();

test.each([false, true])(
  "the deployed production worker honors nightly dispatch %s",
  async (enabled) => {
    source.get.mockResolvedValue({ value: enabled });
    expect(await ciExtendedVerifyEnabled(source.create)).toBe(enabled);
    expect(source.create).toHaveBeenCalledExactlyOnceWith({
      targetingKey: "ci-extended-verify-prod",
      attributes: { environment: "prod", stage: "prod" },
      kinds: { enabled: "boolean" },
      requireFreshSnapshot: true,
    });
    expect(source.get.mock.calls[0]?.[0].flag).toBe(
      "ci-extended-verify-dispatch-enabled",
    );
  },
);

test("absent and unavailable flags keep nightly dispatch disabled", async () => {
  expect(await ciExtendedVerifyEnabled(source.create)).toBe(false);
  source.get.mockRejectedValue(new Error("source unavailable"));
  expect(await ciExtendedVerifyEnabled(source.create)).toBe(false);
});

test.each([0, "true", null])("invalid flag %s fails visibly", async (value) => {
  source.get.mockResolvedValue({ value });
  await expect(ciExtendedVerifyEnabled(source.create)).rejects.toThrow();
});
