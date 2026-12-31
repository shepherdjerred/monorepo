import { expect, test } from "vitest";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import {
  createBehaviorConfig,
  machineCredentials,
  loadBootstrap,
} from "./config.ts";

test.each([true, false])(
  "resolves explicit Support behavior flags (drafts %s)",
  async (drafts) => {
    await initFeatureFlags({
      environment: {
        FEATURE_FLAGS_MODE: "static",
        FEATURE_FLAGS_STATIC_OVERRIDES: JSON.stringify({
          "support-code-drafts-enabled": drafts,
          "support-replies-enabled": !drafts,
        }),
      },
    });

    try {
      const behavior = createBehaviorConfig();
      await expect(behavior.get("codeDraftsEnabled")).resolves.toEqual({
        value: drafts,
        source: "flag",
      });
      await expect(behavior.get("repliesEnabled")).resolves.toEqual({
        value: !drafts,
        source: "flag",
      });
    } finally {
      await shutdownFeatureFlags();
    }
  },
);

test("gives each deployed adapter only its own production channel", () => {
  const media = "m".repeat(32);
  const streambot = "s".repeat(32);
  const credentials = machineCredentials(
    loadBootstrap({
      DATABASE_URL: "postgres://127.0.0.1/support",
      SUPPORT_MEDIA_TOKEN: media,
      SUPPORT_STREAMBOT_TOKEN: streambot,
    }),
  );
  expect(credentials).toEqual([
    { id: "media", token: media, scopes: ["support:adapter:media:prod:media"] },
    {
      id: "streambot",
      token: streambot,
      scopes: ["support:adapter:streambot:prod:streambot-web"],
    },
  ]);
});

test("gives each TSMC survival credential exactly one production operation", () => {
  const intake = "r".repeat(48);
  const importer = "i".repeat(48);
  const erase = "e".repeat(48);
  const staff = "p".repeat(48);
  expect(
    machineCredentials(
      loadBootstrap({
        DATABASE_URL: "postgres://127.0.0.1/support",
        SUPPORT_TSMC_SURVIVAL_PROD_INTAKE_TOKEN: intake,
        SUPPORT_TSMC_SURVIVAL_PROD_IMPORT_TOKEN: importer,
        SUPPORT_TSMC_SURVIVAL_PROD_ERASE_TOKEN: erase,
        SUPPORT_TSMC_SURVIVAL_PROD_STAFF_TOKEN: staff,
      }),
    ),
  ).toEqual([
    {
      id: "tsmc-support-survival-prod-intake",
      token: intake,
      scopes: ["support:intake:tsmc:prod:survival"],
    },
    {
      id: "tsmc-support-survival-prod-import",
      token: importer,
      scopes: ["support:import:tsmc:prod:survival"],
    },
    {
      id: "tsmc-support-survival-prod-erase",
      token: erase,
      scopes: ["support:erase:tsmc:prod:survival"],
    },
    {
      id: "tsmc-support-survival-prod-staff",
      token: staff,
      scopes: ["support:staff:tsmc:prod:survival"],
    },
  ]);
});
