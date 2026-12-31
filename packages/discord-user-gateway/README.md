# @shepherdjerred/discord-user-gateway

Minimal, zero-bloat Discord Gateway v9 user-account client built over native `WebSocket`, `fetch`, and `zod`.

Replaces `discord.js-selfbot-v13` for voice/Go-Live streaming services (`@shepherdjerred/discord-video-stream`, `@shepherdjerred/discord-stream-lifecycle`, `@shepherdjerred/streambot`, and the `discord-plays-*` backends).

## Capabilities

- Gateway v9 lifecycle: `HELLO` (op 10), heartbeating (`HEARTBEAT` op 1 / `HEARTBEAT_ACK` op 11 with zombie-connection detection), `IDENTIFY` (op 2), `READY` hydration (`user`, `sessionId`, `resumeGatewayUrl`, guild membership), `RESUME` (op 6), `RECONNECT` (op 7), and `INVALID_SESSION` (op 9).
- Event surface: `ready`, `raw` (Gateway dispatch frames for `VOICE_STATE_UPDATE`, `VOICE_SERVER_UPDATE`, `STREAM_CREATE`, `STREAM_SERVER_UPDATE`, etc.), `shardDisconnect`, `invalidated`, and `error`.
- Outbound gateway opcodes via `sendOpcode(op, d)` and `ws.broadcast({ op, d })` (opcodes 4, 18, 19, 22).
- Stream preview upload via `postStreamPreview(streamKey, thumbnailDataUrl)` (`POST /api/v9/streams/{streamKey}/preview`).

## Modules

- `@shepherdjerred/discord-user-gateway` (`src/index.ts`) — `DiscordUserGatewayClient`
- `@shepherdjerred/discord-user-gateway/protocol` (`src/protocol.ts`) — Gateway v9 constants, Zod payload schemas, and client types
- `@shepherdjerred/discord-user-gateway/dispatch` (`src/dispatch.ts`) — `GatewaySessionState` (user/session/guild hydration)
- `@shepherdjerred/discord-user-gateway/events` (`src/events.ts`) — `GatewayEventHub` (typed event emitter)
- `@shepherdjerred/discord-user-gateway/gateway` (`src/gateway.ts`) — `GatewayHeartbeatController` and `GatewaySocketSession`
- `@shepherdjerred/discord-user-gateway/fingerprint` (`src/fingerprint.ts`) — Client profiles (`chrome`, `safari`, `firefox`, `edge`, `discord_desktop`), `X-Super-Properties` / REST / WS header builders, minimal safe headers, and live `client_build_number` resolution
- `@shepherdjerred/discord-user-gateway/handoff` (`src/handoff.ts`) — Safe headerless token checks (`checkUserToken`), same-IP `/auth/handoff` session minting (`mintHandoffToken`), and clean session revocation (`logoutUserToken`)
- `@shepherdjerred/discord-user-gateway/mint` (`src/mint.ts`) — `mintAndVerifyFromSource`: handoff minting plus live verification (`READY`, a heartbeat round-trip, and authenticated REST), revoking a token that fails
- `@shepherdjerred/discord-user-gateway/schemas` (`src/schemas.ts`) — Zod schemas for REST messages, channels, guilds, private channels, saved messages, and message search
- `@shepherdjerred/discord-user-gateway/permissions` (`src/permissions.ts`) — Channel permission calculation, permission flags, and channel type checks
- `@shepherdjerred/discord-user-gateway/interactions` (`src/interactions.ts`) — `buildSlashInteraction`, the `POST /interactions` body for a slash command
- `@shepherdjerred/discord-user-gateway/rest` (`src/rest.ts`) — `discordRestRequest`, `postStreamPreview`, `DiscordRestError`, and `DiscordRateLimitError`

## Build and test

```bash
cd packages/discord-user-gateway
bun run build
bun run test
bun run typecheck
bun run lint
```
