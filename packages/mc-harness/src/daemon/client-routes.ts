import {
  CLIENT_ACTION_REQUEST_SCHEMAS,
  type ClientAction,
  type ClientStartRequest,
  type ClientState,
  type ClientSummary,
  ClientActionResponseSchema,
  ClientActionSchema,
  ClientCaptureRequestSchema,
  ClientCaptureResponseSchema,
  ClientListResponseSchema,
  ClientNameSchema,
  ClientStartRequestSchema,
  ClientStatusResponseSchema,
  ClientStopResponseSchema,
} from "#protocol/client.ts";
import type { SandboxBackend } from "#sandbox/provider.ts";
import type { Target } from "#src/target.ts";
import { LIVE_TARGET_ID, readLiveWriteFlags } from "#protocol/live.ts";
import type { LiveService } from "#src/live/service.ts";
import type { ClientManager } from "./clients.ts";
import { body, DaemonError, reply } from "./http.ts";
import { guarded } from "./live-routes.ts";
import { CaptureBoundedActionSchema } from "#protocol/capture.ts";
import { isLocalPaintingUse, isLocalEntityUse } from "./painting-target.ts";
import path from "node:path";
import { z } from "zod";
import { MC_DIR } from "#protocol/paths.ts";
import { RunSchema } from "#protocol/capture-run.ts";
import { recoveryInteraction } from "./capture-recovery.ts";

/** The slice of the daemon context the client routes use. */
type ClientRouteContext = {
  provider: Pick<SandboxBackend, "list">;
  clients: ClientManager;
  live?: LiveService;
  target: (id: string) => Promise<Target>;
  log: (msg: string, extra?: Record<string, unknown>) => void;
};

function detail(result: unknown): string {
  return typeof result === "string" ? result : JSON.stringify(result);
}

function isRestrictedPrism(client: ClientSummary): boolean {
  return (
    client.target === LIVE_TARGET_ID && client.server === "ts-mc.net:25565"
  );
}

async function verifyLiveSessionIdentity(
  ctx: ClientRouteContext,
  target: Target,
  expectedName: string,
  state: ClientState,
): Promise<void> {
  const { players } = await target.bridge.players();
  const matched =
    state.connected &&
    state["name"] === expectedName &&
    typeof state["uuid"] === "string" &&
    players.some(
      (player) => player.name === expectedName && player.uuid === state["uuid"],
    );
  if (!matched) {
    await ctx.clients.stop(
      expectedName,
      "refused mismatched live player identity",
    );
    throw new DaemonError(
      "Live player identity differs from the controlled client",
      409,
    );
  }
}

async function startClient(
  ctx: ClientRouteContext,
  request: Request,
): Promise<Response> {
  const start = await body(request, ClientStartRequestSchema);
  if (
    start.target === LIVE_TARGET_ID &&
    !("capture" in start && start.capture === true)
  ) {
    if (ctx.live === undefined)
      throw new DaemonError("Live service unavailable", 503);
    const status = await ctx.live.write(
      { kind: "client-action", name: start.name, action: "start" },
      readLiveWriteFlags(request.headers),
      async (target) => {
        const summary = await ctx.clients.startLive(start.name);
        const current = await ctx.clients.status(summary.name);
        await verifyLiveSessionIdentity(
          ctx,
          target,
          summary.name,
          current.state,
        );
        return current;
      },
    );
    return reply(ClientStatusResponseSchema, status);
  }
  return start.target === "live"
    ? startLiveClient(ctx, request, start)
    : startSandboxClient(ctx, start);
}

async function boundedAction(
  ctx: ClientRouteContext,
  request: Request,
  client: string,
): Promise<Response> {
  const operation = await body(request, CaptureBoundedActionSchema);
  const { client: summary, state } = await ctx.clients.status(client);
  if (!state.connected) throw new DaemonError("Client is disconnected", 409);
  // A crosshair does not bound placement, physics, plugin effects or held input.
  // Stateful interactions belong to the disposable real-map capture server.
  if (summary.target === "live" && operation.recovery === undefined)
    throw new DaemonError(
      "Stateful capture interactions require a disposable real-map sandbox",
      409,
    );
  const arguments_ =
    summary.target === "live"
      ? recoveryInteraction(
          RunSchema.parse(
            await Bun.file(
              path.join(
                MC_DIR,
                "captures",
                z.string().parse(operation.recovery),
                "run.json",
              ),
            ).json(),
          ),
          client,
          operation,
          state,
        )
      : operation.arguments;
  const target = await ctx.target(summary.target);
  const { worlds } = await target.bridge.info();
  const world = worlds.find((entry) => entry.name === operation.box.world);
  if (world?.key !== state.world)
    throw new DaemonError("Client is outside the declared fixture world", 409);
  if (state.target.kind === "block") {
    const position = state.target["position"];
    const minimum = [
      operation.box.min.x,
      operation.box.min.y,
      operation.box.min.z,
    ];
    const maximum = [
      operation.box.max.x,
      operation.box.max.y,
      operation.box.max.z,
    ];
    if (
      !Array.isArray(position) ||
      position.length !== 3 ||
      !position.every(
        (value, axis) =>
          typeof value === "number" &&
          value >= (minimum[axis] ?? Infinity) &&
          value <= (maximum[axis] ?? -Infinity),
      )
    )
      throw new DaemonError("Crosshair is outside the declared fixture", 409);
  } else if (
    operation.action !== "click" &&
    operation.action !== "sign-write" &&
    operation.action !== "screen-activate" &&
    operation.action !== "screen-type" &&
    !isLocalPaintingUse(
      summary.target,
      operation.action,
      state.target,
      operation.box,
    ) &&
    !isLocalEntityUse(
      summary.target,
      operation.action,
      state.target,
      operation.box,
    )
  )
    throw new DaemonError("Aim at the declared fixture", 409);
  const act = () => ctx.clients.request(client, operation.action, arguments_);
  if (summary.target === "live") {
    if (ctx.live === undefined)
      throw new DaemonError("Live service unavailable", 503);
    const { players } = await target.bridge.players();
    const participant = players.find(
      (player) => player.name === client && player.uuid === state["uuid"],
    );
    if (participant === undefined)
      throw new DaemonError(
        "Live player identity differs from the controlled client",
        409,
      );
    const result = await guarded(
      { target, request, ctx: { live: ctx.live, clients: ctx.clients } },
      () =>
        Promise.resolve({
          kind: "client-act",
          name: client,
          uuid: participant.uuid,
          action: operation.action,
          box: operation.box,
        }),
      act,
    );
    return Response.json({ result });
  }
  return Response.json({ result: await act() });
}

async function startLiveClient(
  ctx: ClientRouteContext,
  request: Request,
  start: ClientStartRequest,
): Promise<Response> {
  if (start.name !== "XiguaJerred" || start.op || start.gameMode !== undefined)
    throw new DaemonError(
      "Live capture uses XiguaJerred without automatic op or game-mode changes",
    );
  if (ctx.live === undefined)
    throw new DaemonError("Live service unavailable", 503);
  const target = await ctx.target("live");
  const existing = ctx.clients
    .list()
    .find((client) => client.name === start.name && client.target === "live");
  const { players } = await target.bridge.players();
  if (
    existing === undefined &&
    players.some((player) => player.name === start.name)
  )
    throw new DaemonError(
      "XiguaJerred is already connected; refusing to replace that session",
      409,
    );
  const status = await guarded(
    { target, request, ctx: { live: ctx.live, clients: ctx.clients } },
    () =>
      Promise.resolve({ kind: "command", command: "capture-session-start" }),
    async () => {
      const summary = await ctx.clients.start({
        name: start.name,
        target: "live",
        game: { host: "mc.ts-mc.net", port: 30_000 },
      });
      const current = await ctx.clients.status(summary.name);
      await verifyLiveSessionIdentity(ctx, target, summary.name, current.state);
      return current;
    },
  );
  return reply(ClientStatusResponseSchema, status);
}

async function startSandboxClient(
  ctx: ClientRouteContext,
  start: ClientStartRequest,
): Promise<Response> {
  const records = await ctx.provider.list();
  const record = records.find((candidate) => candidate.id === start.target);
  if (record === undefined)
    throw new DaemonError(`No sandbox ${start.target}`, 404);
  if (record.status !== "ready")
    throw new DaemonError(`Sandbox ${start.target} is ${record.status}`, 409);
  const summary = await ctx.clients.start({
    name: start.name,
    target: record.id,
    game: record.endpoints.game,
    readyTimeoutSeconds: start.readyTimeoutSeconds,
    ...(record.sourceDirectory === undefined
      ? {}
      : { sourceDirectory: record.sourceDirectory }),
  });
  // Ops and game mode go through the bridge console, as for actors.
  const target = await ctx.target(record.id);
  if (start.op) {
    await target.bridge.command(`op ${start.name}`);
  }
  if (start.gameMode !== undefined) {
    await target.bridge.command(
      `gamemode ${start.gameMode.toLowerCase()} ${start.name}`,
    );
  }
  const { state } = await ctx.clients.status(summary.name);
  return reply(ClientStatusResponseSchema, { client: summary, state });
}

/** POST /clients/:name/:action — `move` is the client protocol's `input`. */
async function clientAction(
  ctx: ClientRouteContext,
  request: Request,
  client: string,
  action: string,
): Promise<Response> {
  if (action === "bounded") return boundedAction(ctx, request, client);
  if (action === "capture") {
    const { out } = await body(request, ClientCaptureRequestSchema);
    return reply(ClientCaptureResponseSchema, {
      path: await ctx.clients.capture(client, out),
    });
  }
  const parsed = ClientActionSchema.safeParse(action);
  if (!parsed.success) {
    throw new DaemonError(`Unknown client action ${action}`, 404);
  }
  const args = await body(request, CLIENT_ACTION_REQUEST_SCHEMAS[parsed.data]);
  const current = await ctx.clients.status(client);
  if (isRestrictedPrism(current.client)) {
    return liveClientAction({
      ctx,
      request,
      client,
      action: parsed.data,
      args,
    });
  }
  const wire = parsed.data === "move" ? "input" : parsed.data;
  const { client: summary, state } = await ctx.clients.status(client);
  let result: unknown;
  if (
    summary.target === "live" &&
    ![
      "release",
      "release-inputs",
      "close",
      "messages",
      "screen-inspect",
      "clear-overlays",
      "record-status",
      "record-cancel",
    ].includes(action)
  ) {
    if (ctx.live === undefined)
      throw new DaemonError("Live service unavailable", 503);
    const target = await ctx.target("live");
    if (
      [
        "use",
        "attack",
        "click",
        "sign-write",
        "screen-activate",
        "screen-type",
      ].includes(action) ||
      (action === "move" &&
        "buttons" in args &&
        args.buttons.some((button) => button === "use" || button === "attack"))
    )
      throw new DaemonError(
        "Stateful capture interactions require a disposable real-map sandbox",
        409,
      );
    if (!state.connected)
      throw new DaemonError("Live client is disconnected", 409);
    result = await guarded(
      { target, request, ctx: { live: ctx.live, clients: ctx.clients } },
      () =>
        Promise.resolve({
          kind: "command",
          command:
            action === "command" && "text" in args
              ? args.text
              : `capture-client-${action}`,
        }),
      () => ctx.clients.request(client, wire, args),
    );
  } else result = await ctx.clients.request(client, wire, args);
  return reply(ClientActionResponseSchema, { detail: detail(result), result });
}

async function liveClientAction(input: {
  ctx: ClientRouteContext;
  request: Request;
  client: string;
  action: ClientAction;
  args: Record<string, unknown>;
}): Promise<Response> {
  const { ctx, request, client, action, args } = input;
  if (ctx.live === undefined)
    throw new DaemonError("Live service unavailable", 503);
  if (action === "command" || action === "attack" || action === "use")
    throw new DaemonError(
      "Commands and interactions are unavailable for live clients",
      403,
    );
  if (
    action === "move" &&
    z
      .array(z.string())
      .parse(args["buttons"])
      .some((button) => button === "attack" || button === "use")
  )
    throw new DaemonError("Live interactions are unavailable", 403);
  if (action === "look" || action === "release")
    return reply(ClientActionResponseSchema, {
      detail: detail(await ctx.clients.request(client, action, args)),
    });
  const wire = action === "move" ? "input" : action;
  const result = await ctx.live.write(
    {
      kind: "client-action",
      name: client,
      action,
    },
    readLiveWriteFlags(request.headers),
    () => ctx.clients.request(client, wire, args),
  );
  return reply(ClientActionResponseSchema, { detail: detail(result) });
}

async function clientRoute(
  ctx: ClientRouteContext,
  request: Request,
  name: string,
  action: string | undefined,
): Promise<Response> {
  const parsed = ClientNameSchema.safeParse(name);
  if (!parsed.success) {
    throw new DaemonError(`Invalid client name ${name}`);
  }
  const client = parsed.data;
  if (action !== undefined && request.method === "POST") {
    return clientAction(ctx, request, client, action);
  }
  if (action === undefined && request.method === "GET") {
    return reply(ClientStatusResponseSchema, await ctx.clients.status(client));
  }
  if (action === undefined && request.method === "DELETE") {
    const summary = ctx.clients.list().find((item) => item.name === client);
    if (summary?.target === LIVE_TARGET_ID) {
      const reason = readLiveWriteFlags(request.headers).reason;
      if (reason === undefined)
        throw new DaemonError('Live client stop needs --reason "<why>"', 400);
      await ctx.clients.stop(client, reason);
    } else await ctx.clients.stop(client);
    ctx.log("client stopped", { name: client });
    return reply(ClientStopResponseSchema, { stopped: [client] });
  }
  throw new DaemonError(
    `Unknown route ${request.method} /clients/${client}${action === undefined ? "" : `/${action}`}`,
    404,
  );
}

/** `/clients[/:name[/:action]]`. */
export async function dispatchClients(
  ctx: ClientRouteContext,
  request: Request,
  name: string | undefined,
  action: string | undefined,
): Promise<Response> {
  if (name !== undefined) {
    return clientRoute(ctx, request, name, action);
  }
  if (request.method === "GET") {
    return reply(ClientListResponseSchema, { clients: ctx.clients.list() });
  }
  if (request.method === "POST") {
    return startClient(ctx, request);
  }
  throw new DaemonError(`Unknown route ${request.method} /clients`, 404);
}
