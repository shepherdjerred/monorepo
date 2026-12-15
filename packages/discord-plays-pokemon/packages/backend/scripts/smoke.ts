#!/usr/bin/env bun
/**
 * Smoke test for the discord-plays-pokemon image.
 *
 * The app boots from the inner-monorepo root, loads a minimal `config.toml`
 * that passes Zod validation with dummy tokens, and attempts a Discord login
 * that fails with the expected token error. Bugsink is disabled inside the
 * smoke container so that deliberate failure remains local to CI. A clean exit
 * or timeout-kill also counts (startup ran without an unexpected crash).
 */
import { runDockerSmokeTest } from "@shepherdjerred/discord-plays-core/smoke/docker-smoke.ts";

// Minimal config.toml that passes Zod validation but uses dummy tokens. The bot
// is enabled so the Discord login runs and rejects with TokenInvalid; game/
// stream/web are disabled so no ROM, voice, or port binding is needed.
const CONFIG_TOML = `
server_id = "000000000000000000"

[bot]
enabled = true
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
enabled = false
channel_id = "000000000000000000"
dynamic_streaming = false
minimum_in_channel = 0
require_watching = false

[stream.userbot]
id = "000000000000000000"
token = "smoke-test-dummy-selfbot-token"

[stream.video]
scale = 3
frame_rate = 30
bitrate_kbps = 1500
bitrate_max_kbps = 4000

[game]
enabled = false
wasm_path = "packages/backend/assets/pokeemerald.wasm"

[game.commands]
enabled = false
channel_id = "000000000000000000"
max_actions_per_command = 1
max_quantity_per_action = 1
key_press_duration_in_milliseconds = 100
delay_between_actions_in_milliseconds = 100

[game.commands.burst]
duration_in_milliseconds = 100
delay_in_milliseconds = 100
quantity = 1

[game.commands.chord]
duration_in_milliseconds = 100
max_commands = 1
max_total = 1
delay = 100

[game.commands.hold]
duration_in_milliseconds = 100

[web]
enabled = false
cors = false
port = 3000
assets = "/tmp"

[web.api]
enabled = false
`;

await runDockerSmokeTest({
  image: "discord-plays-pokemon:dev",
  containerPrefix: "smoke-dpp",
  configToml: CONFIG_TOML,
  // Lands in the inner-monorepo root, where getConfig() reads it.
  configDestPath: "/app/packages/discord-plays-pokemon/config.toml",
});
