import { beforeEach, expect, test, vi } from "vitest";
import type {
  FlagConfigSource,
  FlagSourceOptions,
} from "@shepherdjerred/feature-flags/config-source.ts";
import { dailyReportNotificationsConfig } from "./report-notifications.ts";

const flag = vi.fn<FlagConfigSource["get"]>();
const source = vi.fn<(options: FlagSourceOptions) => FlagConfigSource>();

beforeEach(() => {
  vi.resetAllMocks();
  flag.mockResolvedValue(undefined);
  source.mockImplementation(() => ({ name: "flag", get: flag }));
});

test("defaults prod notifications on and targets the activity namespace", async () => {
  expect(await dailyReportNotificationsConfig("prod", source)).toMatchObject({
    value: true,
    source: "default",
  });
  expect(source).toHaveBeenCalledWith({
    targetingKey: "temporal-reports-prod",
    attributes: { stage: "prod" },
    kinds: { enabled: "boolean" },
    requireFreshSnapshot: true,
  });
});

test.each([false, true])(
  "resolves explicit %s on every call",
  async (value) => {
    flag.mockResolvedValue({ value });
    expect(await dailyReportNotificationsConfig("beta", source)).toMatchObject({
      value,
      source: "flag",
    });
  },
);

test.each([0, 1, "true", "false", null])(
  "rejects invalid present flag %s",
  async (value) => {
    flag.mockResolvedValue({ value });
    await expect(
      dailyReportNotificationsConfig("prod", source),
    ).rejects.toThrow();
  },
);

test("uses the declared prod default on source failure and observes its provenance", async () => {
  flag.mockRejectedValue(new Error("provider unavailable"));
  expect(await dailyReportNotificationsConfig("prod", source)).toMatchObject({
    value: true,
    source: "default",
  });
});

test("retains the beta cadence-mail default", async () => {
  expect(await dailyReportNotificationsConfig("beta", source)).toMatchObject({
    value: false,
    source: "default",
  });
});
