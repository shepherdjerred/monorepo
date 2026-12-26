import * as Sentry from "@sentry/bun";
import type { Client } from "@temporalio/client";
import {
  HomeAssistantEventClient,
  HomeAssistantRestClient,
  type EventEnvelope,
} from "@shepherdjerred/home-assistant";
import {
  handleIosAction,
  handleStateChanged,
  syncPetCareStates,
} from "./triggers.ts";
import {
  signalChristmasTreeReconciler,
  signalClimateReconciler,
  syncRoborockStates,
} from "./ha-signals.ts";
import { syncHueSyncAdaptiveLighting } from "./hue-lighting.ts";
import { startGithubWebhook, type WebhookHandle } from "./github-webhook.ts";
import {
  startAgentTaskApi,
  type AgentTaskApiHandle,
} from "./agent-task-api.ts";
import {
  startXcodeCloudWebhook,
  type XcodeCloudWebhookHandle,
} from "./xcode-cloud-webhook.ts";
import { startSleepWebhook, type SleepWebhookHandle } from "./sleep-webhook.ts";
import type { AgentChatDiscordHandle } from "./agent-chat-discord-bot.ts";
import { startAgentChatDiscordSupervisor } from "./agent-chat-discord-supervisor.ts";
import { trackEventBridgeConnection } from "./connection-health.ts";
import { haEventBridgeConnected } from "#observability/metrics.ts";

export type EventBridgeHandle = {
  close: () => Promise<void>;
};

export function startHttpServers(client: Client): EventBridgeHandle {
  // GitHub webhook server is optional — only start when the secret is set.
  // Local dev / smoke tests can run the worker without webhook ingest.
  let webhook: WebhookHandle | undefined;
  if ((Bun.env["GITHUB_WEBHOOK_SECRET"] ?? "") === "") {
    console.warn("GITHUB_WEBHOOK_SECRET not set; skipping PR webhook server");
  } else {
    webhook = startGithubWebhook(client);
  }

  const agentTaskApi: AgentTaskApiHandle = startAgentTaskApi(client);
  const agentChatDiscord: AgentChatDiscordHandle =
    startAgentChatDiscordSupervisor(client);
  let sleepWebhook: SleepWebhookHandle | undefined;
  if ((Bun.env["SLEEP_WEBHOOK_TOKEN"] ?? "") === "") {
    console.warn("SLEEP_WEBHOOK_TOKEN not set; skipping sleep webhook server");
  } else {
    sleepWebhook = startSleepWebhook(client);
  }

  // Xcode Cloud webhook receiver is optional — only start when its token is
  // set. Translates iOS build-failure webhooks into Alertmanager alerts.
  let xcodeCloud: XcodeCloudWebhookHandle | undefined;
  if ((Bun.env["XCODE_CLOUD_WEBHOOK_TOKEN"] ?? "") === "") {
    console.warn(
      "XCODE_CLOUD_WEBHOOK_TOKEN not set; skipping Xcode Cloud webhook server",
    );
  } else {
    xcodeCloud = startXcodeCloudWebhook();
  }

  return {
    async close() {
      if (webhook !== undefined) {
        await webhook.close();
      }
      await agentTaskApi.close();
      await agentChatDiscord.close();
      if (sleepWebhook !== undefined) {
        await sleepWebhook.close();
      }
      if (xcodeCloud !== undefined) {
        await xcodeCloud.close();
      }
    },
  };
}

const EVENT_BRIDGE_DRAIN_TIMEOUT_MS = 3000;

export async function drainWithTimeout(
  pending: Iterable<Promise<unknown>>,
  timeoutMs: number,
): Promise<void> {
  const list = [...pending];
  if (list.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(list),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export type EventBridgeEventSource = {
  readonly connect: () => Promise<void>;
  readonly close: () => Promise<void>;
  readonly onConnectionChange: HomeAssistantEventClient["onConnectionChange"];
  readonly subscribeEvents: (
    eventType: "ios.action_fired" | "state_changed",
    handler: (event: EventEnvelope) => Promise<void>,
  ) => Promise<unknown>;
};

export type StartEventBridgeDeps = {
  readonly events?: EventBridgeEventSource;
  readonly rest?: HomeAssistantRestClient;
  readonly drainTimeoutMs?: number;
  readonly onIosAction?: (event: EventEnvelope) => Promise<void>;
  readonly onStateChanged?: (event: EventEnvelope) => Promise<void>;
  readonly syncPetCare?: () => Promise<void>;
  readonly syncRoborock?: () => Promise<void>;
  readonly syncHueSync?: () => Promise<void>;
  readonly signalClimate?: () => Promise<void>;
  readonly signalChristmasTree?: () => Promise<void>;
};

function createDefaultHaClients(): {
  readonly events: HomeAssistantEventClient;
  readonly rest: HomeAssistantRestClient;
} {
  const baseUrl = Bun.env["HA_URL"];
  const token = Bun.env["HA_TOKEN"];
  if (baseUrl === undefined || baseUrl === "") {
    throw new Error("HA_URL environment variable is required");
  }
  if (token === undefined || token === "") {
    throw new Error("HA_TOKEN environment variable is required");
  }
  return {
    events: new HomeAssistantEventClient({ baseUrl, token }),
    rest: new HomeAssistantRestClient({ baseUrl, token }),
  };
}

function resolveEventBridgeClients(deps: StartEventBridgeDeps | undefined): {
  readonly events: EventBridgeEventSource;
  readonly rest: HomeAssistantRestClient | undefined;
} {
  const needsRest =
    deps?.rest === undefined &&
    (deps?.onStateChanged === undefined ||
      deps.syncPetCare === undefined ||
      deps.syncRoborock === undefined ||
      deps.syncHueSync === undefined);
  if (!needsRest && deps.events !== undefined) {
    return { events: deps.events, rest: deps.rest };
  }
  const defaults = createDefaultHaClients();
  return {
    events: deps?.events ?? defaults.events,
    rest: deps?.rest ?? defaults.rest,
  };
}

function resolveEventBridgeSyncers(
  client: Client,
  deps: StartEventBridgeDeps | undefined,
  requireRest: () => HomeAssistantRestClient,
): {
  readonly syncPetCare: () => Promise<void>;
  readonly syncRoborock: () => Promise<void>;
  readonly syncHueSync: () => Promise<void>;
  readonly signalClimate: () => Promise<void>;
  readonly signalChristmasTree: () => Promise<void>;
} {
  return {
    syncPetCare:
      deps?.syncPetCare ?? (() => syncPetCareStates(client, requireRest())),
    syncRoborock:
      deps?.syncRoborock ?? (() => syncRoborockStates(client, requireRest())),
    syncHueSync:
      deps?.syncHueSync ?? (() => syncHueSyncAdaptiveLighting(requireRest())),
    signalClimate:
      deps?.signalClimate ?? (() => signalClimateReconciler(client)),
    signalChristmasTree:
      deps?.signalChristmasTree ??
      (() => signalChristmasTreeReconciler(client, "sync")),
  };
}

function resolveEventBridgeRuntime(
  client: Client,
  deps: StartEventBridgeDeps | undefined,
): {
  readonly events: EventBridgeEventSource;
  readonly drainTimeoutMs: number;
  readonly onIosAction: (event: EventEnvelope) => Promise<void>;
  readonly onStateChanged: (event: EventEnvelope) => Promise<void>;
  readonly syncPetCare: () => Promise<void>;
  readonly syncRoborock: () => Promise<void>;
  readonly syncHueSync: () => Promise<void>;
  readonly signalClimate: () => Promise<void>;
  readonly signalChristmasTree: () => Promise<void>;
} {
  const { events, rest } = resolveEventBridgeClients(deps);
  const requireRest = (): HomeAssistantRestClient => {
    if (rest === undefined) {
      throw new Error("Event bridge REST client is required");
    }
    return rest;
  };
  return {
    events,
    drainTimeoutMs: deps?.drainTimeoutMs ?? EVENT_BRIDGE_DRAIN_TIMEOUT_MS,
    onIosAction: deps?.onIosAction ?? handleIosAction(client),
    onStateChanged:
      deps?.onStateChanged ?? handleStateChanged(client, requireRest()),
    ...resolveEventBridgeSyncers(client, deps, requireRest),
  };
}

export async function startEventBridge(
  client: Client,
  deps?: StartEventBridgeDeps,
): Promise<EventBridgeHandle> {
  const runtime = resolveEventBridgeRuntime(client, deps);
  const { events, drainTimeoutMs } = runtime;
  const health = trackEventBridgeConnection(events, haEventBridgeConnected);
  const inFlight = new Set<Promise<void>>();
  let closing = false;
  let subscriptionsStarted = false;
  let stateSyncInFlight = false;
  let stateSyncAgain = false;

  const track = (work: () => Promise<void>): Promise<void> => {
    if (closing) return Promise.resolve();
    const entry: { promise?: Promise<void> } = {};
    const run = async (): Promise<void> => {
      try {
        await work();
      } finally {
        if (entry.promise !== undefined) {
          inFlight.delete(entry.promise);
        }
      }
    };
    const promise = run();
    entry.promise = promise;
    inFlight.add(promise);
    return promise;
  };

  const runStateSyncStep = async (
    label: string,
    step: () => Promise<void>,
  ): Promise<void> => {
    if (closing) return;
    try {
      await step();
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`Failed to reconcile ${label}: ${detail}`);
      Sentry.captureException(error, {
        tags: { component: "ha-event-bridge", operation: `sync ${label}` },
      });
    }
  };

  const requestStateSync = (): void => {
    if (closing || !subscriptionsStarted) return;
    if (stateSyncInFlight) {
      stateSyncAgain = true;
      return;
    }
    stateSyncInFlight = true;
    void track(async () => {
      try {
        await runStateSyncStep("pet-care states", runtime.syncPetCare);
        await runStateSyncStep("Roborock states", runtime.syncRoborock);
        await runStateSyncStep("Hue Sync lighting", runtime.syncHueSync);
        await runStateSyncStep("climate", runtime.signalClimate);
        await runStateSyncStep("christmas-tree", runtime.signalChristmasTree);
      } finally {
        stateSyncInFlight = false;
        if (!closing && stateSyncAgain) {
          stateSyncAgain = false;
          requestStateSync();
        } else {
          stateSyncAgain = false;
        }
      }
    });
  };

  events.onConnectionChange((state) => {
    if (state === "ready") requestStateSync();
  });
  events.onConnectionChange((state, detail) => {
    if (state === "error" || state === "handler-error") {
      const message =
        detail instanceof Error ? detail.message : JSON.stringify(detail);
      console.error(`HA event bridge error: ${message}`);
      // A lost connection is retried; a failed handler lost an event.
      if (state === "handler-error") {
        Sentry.captureException(detail, {
          tags: { component: "ha-event-bridge", operation: "handle event" },
        });
      }
      return;
    }
    console.warn(`HA event bridge state: ${state}`);
  });

  try {
    await events.connect();
    await events.subscribeEvents("ios.action_fired", (event) =>
      track(() => runtime.onIosAction(event)),
    );
    await events.subscribeEvents("state_changed", (event) =>
      track(() => runtime.onStateChanged(event)),
    );
    subscriptionsStarted = true;
    health.subscriptionsStarted();
    await runtime.syncPetCare();
    await runtime.syncRoborock();
    await runtime.syncHueSync();
    await runtime.signalClimate();
    await runtime.signalChristmasTree();
  } catch (error: unknown) {
    // A supervisor retry must not leave a partially subscribed client alive.
    closing = true;
    stateSyncAgain = false;
    await events.close();
    health.stop();
    await drainWithTimeout(inFlight, drainTimeoutMs);
    throw error;
  }
  console.warn("HA event bridge subscriptions active");

  return {
    async close() {
      closing = true;
      stateSyncAgain = false;
      await events.close();
      health.stop();
      await drainWithTimeout(inFlight, drainTimeoutMs);
    },
  };
}
