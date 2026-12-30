import { expect, test } from "vitest";
import { machineCredentials, loadBootstrap } from "./config.ts";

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
