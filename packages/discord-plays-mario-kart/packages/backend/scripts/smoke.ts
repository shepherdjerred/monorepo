#!/usr/bin/env bun
/**
 * Smoke test for the discord-plays-mario-kart image.
 *
 * Run the REAL container entrypoint (including the `prisma db push` prelude) so
 * a broken migration command can't sail through. The emulator is disabled (no
 * ROM in CI); the stream is enabled so the selfbot login runs and rejects with
 * the expected token error. Bugsink is disabled inside the smoke container so
 * that deliberate failure remains local to CI. A clean exit or timeout-kill
 * also counts.
 */
import { runDockerSmokeTest } from "@shepherdjerred/discord-plays-core/smoke/docker-smoke.ts";

const IMAGE = "discord-plays-mario-kart:dev";

// Minimal config.toml that passes Zod validation but uses dummy tokens.
// emulator disabled (no ROM available in CI); stream enabled so the selfbot
// login runs and rejects with TokenInvalid.
const CONFIG_TOML = `
server_id = "000000000000000000"

[bot]
enabled = false
discord_token = "smoke-test-dummy-token"
application_id = "000000000000000000"

[bot.commands]
enabled = false
update = false

[bot.commands.screenshot]
enabled = false

[bot.notifications]
channel_id = "000000000000000000"
enabled = false

[stream]
enabled = true
channel_id = "000000000000000000"
dynamic_streaming = false
minimum_in_channel = 0
require_watching = false

[stream.userbot]
id = "000000000000000000"
token = "smoke-test-dummy-selfbot-token"

[stream.video]
scale = 2
frame_rate = 30
bitrate_kbps = 1500
bitrate_max_kbps = 4000

[emulator]
enabled = false
rom_path = "roms/mariokart64.z64"
seats = 4

[web]
enabled = false
cors = false
port = 8081
assets = "/tmp"

[web.api]
enabled = false
`;

await runDockerSmokeTest({
  image: IMAGE,
  containerPrefix: "smoke-dpmk",
  configToml: CONFIG_TOML,
  // Lands in the inner-monorepo root, where getConfig() reads it.
  configDestPath: "/app/packages/discord-plays-mario-kart/config.toml",
  // Writable SQLite target for the `prisma db push` prelude (prod uses a PVC;
  // here any writable path works).
  extraEnv: ["DATABASE_PATH=/tmp/smoke-leaderboard.db"],
  preCheck: async (sh) => {
    const installSmoke = await sh([
      "docker",
      "run",
      "--rm",
      "--user",
      "1000:1000",
      "--env",
      "HOME=/tmp",
      "--workdir",
      "/app/packages/discord-plays-mario-kart/packages/backend",
      IMAGE,
      "bun",
      "run",
      "smoke:spaghetti-install",
    ]);
    if (installSmoke.code !== 0) {
      throw new Error(
        `SpaghettiKart install smoke failed:\n${installSmoke.stdout}\n${installSmoke.stderr}`,
      );
    }
    const installSmokeOutput =
      `${installSmoke.stdout}\n${installSmoke.stderr}`.trim();
    if (installSmokeOutput.length > 0) {
      console.error(installSmokeOutput);
    }
  },
});
