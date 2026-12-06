import { parseArgs } from "node:util";
import { requireCredentialsFor } from "../../../../packages/llm-runtime/src/index.ts";
import {
  BRIDGE_MODEL_ID,
  createGlitterLlmRuntime,
  startChatBridge,
  type ChatBridgeEvent,
} from "./chat-bridge.ts";
import { ALL_PERSONAS } from "./personas.ts";

function formatBridgeEvent(event: ChatBridgeEvent): string {
  switch (event.kind) {
    case "started": {
      return `[bridge] Watching ${event.logPath} (offset ${String(event.initialOffset)})\n`;
    }
    case "replied": {
      return `[bridge] ${event.speakerName} -> ${event.botName}: ${event.reply}\n`;
    }
    case "error": {
      return `[bridge] ERROR: ${event.message}\n`;
    }
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      log: { type: "string" },
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "28961" },
      "rcon-password": { type: "string" },
      model: { type: "string", default: BRIDGE_MODEL_ID },
      "poll-ms": { type: "string", default: "250" },
    },
    strict: true,
    allowPositionals: false,
  });

  const logPath = values.log?.trim() ?? "";
  if (logPath.length === 0) {
    throw new Error(
      "Usage: cli-bridge.ts --log <path-to-games_mp.log> [--host 127.0.0.1] [--port 28961] [--rcon-password <pw>]",
    );
  }

  const rconPassword =
    values["rcon-password"] ?? Bun.env["IW4X_RCON_PASSWORD"] ?? "";
  if (rconPassword.length === 0) {
    throw new Error(
      "Missing RCon password: pass --rcon-password or set IW4X_RCON_PASSWORD",
    );
  }

  const port = Number.parseInt(values.port, 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65_535) {
    throw new Error(`Invalid port: ${values.port}`);
  }

  const pollIntervalMs = Number.parseInt(values["poll-ms"], 10);
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 50) {
    throw new Error(`Invalid --poll-ms: ${values["poll-ms"]}`);
  }

  const modelId = values.model;
  requireCredentialsFor(modelId);
  const runtime = createGlitterLlmRuntime();

  const handle = await startChatBridge({
    logPath,
    host: values.host,
    port,
    rconPassword,
    runtime,
    personas: ALL_PERSONAS,
    model: modelId,
    pollIntervalMs,
    onEvent(event) {
      if (event.kind === "error") {
        process.stderr.write(formatBridgeEvent(event));
      } else {
        process.stdout.write(formatBridgeEvent(event));
      }
    },
  });

  const shutdown = (): void => {
    handle.stop();
    process.stdout.write("[bridge] Stopped.\n");
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

try {
  await main();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}
