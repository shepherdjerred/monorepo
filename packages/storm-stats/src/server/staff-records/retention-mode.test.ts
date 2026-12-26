import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags/index.ts";
import { afterEach, expect, test, vi } from "vitest";
import { readStaffRetentionMode } from "@shepherdjerred/storm-stats/server/config.ts";

afterEach(async () => {
  await shutdownFeatureFlags();
  vi.restoreAllMocks();
});

/** Starts the real flag client; `answer` is the mode Flags serves, or null when it is down. */
async function startFlags(answer: () => string | null): Promise<void> {
  let revision = 0;
  vi.spyOn(console, "warn").mockReturnValue();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const mode = answer();
    if (mode === null) throw new Error("connect ECONNREFUSED");
    revision += 1;
    return Response.json({
      result: {
        data: {
          kind: "snapshot",
          deployment: "storm/prod",
          revision,
          flags: [
            {
              type: "variant",
              key: "storm-stats-staff-retention-mode",
              value: mode,
            },
          ],
        },
      },
    });
  });
  await initFeatureFlags({
    environment: {
      FEATURE_FLAGS_MODE: "flags",
      FLAGS_URL: "http://flags.invalid:8080",
      FLAGS_DEPLOYMENT: "storm/prod",
    },
  });
}

const read = () =>
  readStaffRetentionMode({
    environmentStage: "production",
    flagsDisabled: false,
  });

test("a cached delete doesn't outlive a Flags outage", async () => {
  let answer: string | null = "delete";
  await startFlags(() => answer);
  expect(await read()).toBe("delete");
  answer = null;
  expect(await read()).toBe("report");
});

test("setting delete back to report applies on the next call", async () => {
  let answer = "delete";
  await startFlags(() => answer);
  expect(await read()).toBe("delete");
  answer = "report";
  expect(await read()).toBe("report");
});

test("without a flag client the mode is report", async () => {
  expect(
    await readStaffRetentionMode({
      environmentStage: "development",
      flagsDisabled: true,
    }),
  ).toBe("report");
});
