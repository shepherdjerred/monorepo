import {
  CommandRequestSchema,
  CommandResponseSchema,
} from "#protocol/bridge.ts";
import {
  ConsoleCommandRequestSchema,
  ConsoleCommandResponseSchema,
} from "#protocol/ipc.ts";
import { LIVE_TARGET_ID } from "#protocol/live.ts";
import { body, DaemonError, reply } from "./http.ts";
import { guarded } from "./live-routes.ts";
import type { TargetCall } from "./context.ts";

export async function commandPost(call: TargetCall): Promise<Response | null> {
  const { action, ctx, request, target } = call;
  if (action === "console-command") {
    if (target.kind === LIVE_TARGET_ID || target.sendConsole === undefined) {
      throw new DaemonError(
        "Console log dispatch requires a disposable sandbox",
        409,
      );
    }
    const { command } = await body(request, ConsoleCommandRequestSchema);
    ctx.log("sandbox console command", { target: target.id, command });
    await target.sendConsole(command);
    return reply(ConsoleCommandResponseSchema, { queued: true });
  }
  if (action !== "command") return null;
  const { command } = await body(request, CommandRequestSchema);
  ctx.log("command", { target: target.id, command });
  return reply(
    CommandResponseSchema,
    await guarded(
      call,
      () => Promise.resolve({ kind: "command", command }),
      (live) => live.bridge.command(command),
    ),
  );
}
