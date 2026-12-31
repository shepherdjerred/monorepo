import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import {
  CLASSIC_UNSCORABLE_MESSAGE,
  refuseUnscorableCompetition,
} from "#src/lib/competitions/scorable.ts";
import { testGuildId } from "#src/testing/test-ids.ts";

const GUILD = testGuildId("620001");
// The one Classic queue still running then is the one Riot never publishes.
const AFTER_MAYHEM = new Date("2026-12-31T12:00:00.000Z");

beforeAll(async () => {
  await initFeatureFlags({ environment: { FEATURE_FLAGS_MODE: "disabled" } });
});

// Off, as in production; outside it the client is on for everyone.
beforeEach(() => {
  addFlagOverride("scout_client_ingestion", false, { server: GUILD });
});

afterEach(() => {
  resetFlagOverrides("scout_client_ingestion");
});

afterAll(async () => {
  await shutdownFeatureFlags();
});

function refusal(gameVariant: "MODERN" | "CLASSIC", now = AFTER_MAYHEM) {
  return refuseUnscorableCompetition({ guildId: GUILD, gameVariant, now });
}

describe("refuseUnscorableCompetition", () => {
  test("refuses League Classic while nothing can deliver its results", async () => {
    await expect(refusal("CLASSIC")).resolves.toEqual({
      kind: "results_unavailable",
      message: CLASSIC_UNSCORABLE_MESSAGE,
    });
  });

  test("allows it where the Scout Client can send results in", async () => {
    resetFlagOverrides("scout_client_ingestion");
    await expect(refusal("CLASSIC")).resolves.toBeNull();
  });

  test("allows it while a Classic queue Riot publishes is running", async () => {
    await expect(
      refusal("CLASSIC", new Date("2026-08-01T12:00:00.000Z")),
    ).resolves.toBeNull();
  });

  test("refuses it before any Classic queue exists, client or not", async () => {
    resetFlagOverrides("scout_client_ingestion");
    await expect(
      refusal("CLASSIC", new Date("2026-07-01T12:00:00.000Z")),
    ).resolves.not.toBeNull();
  });

  test("never refuses a Modern competition", async () => {
    await expect(refusal("MODERN")).resolves.toBeNull();
  });
});
