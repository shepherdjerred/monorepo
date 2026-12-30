import type { AnyRouter } from "@tanstack/react-router";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  MAX_EVENTS_PER_BATCH,
  clampName,
  defaultMonotonicNow,
  defaultSend,
  generateUuidV4,
  loadOrCreateClientId,
  takeNextBatch,
} from "./telemetry-transport.ts";

const CONSOLE_TELEMETRY_ENDPOINT = `${APP_HOSTS.analytics}/api/v1/console-telemetry`;
const SLOW_CALL_MS = 500;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FLUSH_DELAY_MS = 2000;
const MAX_BATCH_SIZE = 100;

type ConsoleTelemetryId = (typeof CONSOLES)[number]["id"];

type ConsoleRouteViewEvent = {
  readonly event: "console_route_view";
  readonly id: string;
  readonly ageMs: number;
  readonly route: string;
  readonly view: "load" | "navigate";
  readonly outcome: "usable" | "error" | "abandoned";
  readonly durationMs: number;
};

type ConsoleApiSlowEvent = {
  readonly event: "console_api_slow";
  readonly id: string;
  readonly ageMs: number;
  readonly route: string;
  readonly procedure: string;
  readonly outcome: "ok" | "error" | "aborted";
  readonly durationMs: number;
  readonly batchSize: number;
  readonly optional: boolean;
};

type ConsoleTelemetryEvent = ConsoleRouteViewEvent | ConsoleApiSlowEvent;

export type ConsoleAnalyticsOptions = {
  readonly service: ConsoleTelemetryId;
  readonly production: boolean;
  readonly origin?: string;
  readonly endpoint?: string;
  readonly flushDelayMs?: number;
  readonly now?: () => number;
  readonly monotonicNow?: () => number;
  readonly send?: (endpoint: string, body: string) => void;
};

export type ConsoleAnalyticsHandle = {
  readonly active: boolean;
  readonly flush: () => void;
  readonly dispose: () => void;
};

type QueuedPayload =
  | Omit<ConsoleRouteViewEvent, "ageMs">
  | Omit<ConsoleApiSlowEvent, "ageMs">;

type ActiveSession = {
  readonly endpoint: string;
  readonly clientId: string;
  readonly flushDelayMs: number;
  readonly now: () => number;
  readonly monotonicNow: () => number;
  readonly send: (endpoint: string, body: string) => void;
  readonly queue: {
    readonly occurredAt: number;
    readonly payload: QueuedPayload;
  }[];
  readonly leaveHooks: Set<() => void>;
  currentRoute: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  disposed: boolean;
  readonly cleanupListeners: () => void;
};

let activeSession: ActiveSession | undefined;

function flushSession(session: ActiveSession): void {
  if (session.timer !== undefined) {
    clearTimeout(session.timer);
    session.timer = undefined;
  }
  if (session.queue.length === 0) return;

  const flushedAt = session.now();
  const events: ConsoleTelemetryEvent[] = session.queue
    .splice(0)
    .map((item) => ({
      ...item.payload,
      ageMs: Math.min(
        MAX_AGE_MS,
        Math.max(0, Math.round(flushedAt - item.occurredAt)),
      ),
    }));

  let cursor = 0;
  while (cursor < events.length) {
    const { body, nextIndex } = takeNextBatch(session.clientId, events, cursor);
    cursor = nextIndex;
    if (body !== undefined) {
      try {
        session.send(session.endpoint, body);
      } catch {
        // Best-effort delivery only.
      }
    }
  }
}

function enqueueEvent(payload: QueuedPayload): void {
  const session = activeSession;
  if (session === undefined || session.disposed) return;
  try {
    session.queue.push({ occurredAt: session.now(), payload });
    if (session.queue.length >= MAX_EVENTS_PER_BATCH) {
      flushSession(session);
      return;
    }
    session.timer ??= setTimeout(() => {
      flushSession(session);
    }, session.flushDelayMs);
  } catch {
    // Never propagate telemetry errors.
  }
}

function recordRouteView(
  route: string,
  view: "load" | "navigate",
  outcome: "usable" | "error" | "abandoned",
  durationMs: number,
): void {
  enqueueEvent({
    event: "console_route_view",
    id: generateUuidV4(),
    route: clampName(route),
    view,
    outcome,
    durationMs: Math.max(0, Math.round(durationMs)),
  });
}

function disposeSession(session: ActiveSession): void {
  if (session.disposed) return;
  flushSession(session);
  session.disposed = true;
  session.cleanupListeners();
  session.leaveHooks.clear();
  if (activeSession === session) activeSession = undefined;
}

function noop(): void {
  // Inactive telemetry handle.
}

/**
 * Initializes best-effort console telemetry (`console_route_view` and
 * `console_api_slow`) for a catalogued operator console. Only production builds
 * running on the console's canonical tailnet origin send events; tests, local
 * development, and unrecognized origins stay inactive.
 */
export function initConsoleAnalytics(
  options: ConsoleAnalyticsOptions,
): ConsoleAnalyticsHandle {
  const entry = CONSOLES.find((candidate) => candidate.id === options.service);
  const origin =
    options.origin ?? (typeof location === "undefined" ? "" : location.origin);

  if (entry === undefined || !options.production || origin !== entry.origin) {
    return { active: false, flush: noop, dispose: noop };
  }
  if (activeSession !== undefined) disposeSession(activeSession);

  const leaveHooks = new Set<() => void>();
  const onPageLeave = (): void => {
    for (const hook of leaveHooks) {
      try {
        hook();
      } catch {
        // Ignore individual hook errors.
      }
    }
    if (activeSession === session) flushSession(session);
  };
  const onVisibilityChange = (): void => {
    try {
      if (globalThis.document.visibilityState === "hidden") onPageLeave();
    } catch {
      // Ignore environments without document.
    }
  };
  const cleanupListeners = (): void => {
    try {
      globalThis.window.removeEventListener("pagehide", onPageLeave);
      globalThis.document.removeEventListener(
        "visibilitychange",
        onVisibilityChange,
      );
    } catch {
      // Ignore cleanup errors.
    }
  };

  const session: ActiveSession = {
    endpoint: options.endpoint ?? CONSOLE_TELEMETRY_ENDPOINT,
    clientId: loadOrCreateClientId(),
    flushDelayMs: options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS,
    now: options.now ?? (() => Date.now()),
    monotonicNow: options.monotonicNow ?? defaultMonotonicNow,
    send: options.send ?? defaultSend,
    queue: [],
    leaveHooks,
    currentRoute: "unknown",
    timer: undefined,
    disposed: false,
    cleanupListeners,
  };
  activeSession = session;

  try {
    globalThis.window.addEventListener("pagehide", onPageLeave);
    globalThis.document.addEventListener(
      "visibilitychange",
      onVisibilityChange,
    );
  } catch {
    // Best-effort lifecycle listeners.
  }

  return {
    active: true,
    flush: () => {
      flushSession(session);
    },
    dispose: () => {
      disposeSession(session);
    },
  };
}

function resolveRoutePattern(router: AnyRouter): string {
  try {
    const routesById: Record<string, unknown> = router.routesById;
    const { matches } = router.state;
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const routeId: unknown = matches[index]?.routeId;
      if (typeof routeId !== "string") continue;
      const route: unknown = routesById[routeId];
      if (typeof route !== "object" || route === null) continue;
      const fullPath: unknown = Reflect.get(route, "fullPath");
      if (typeof fullPath === "string" && fullPath.length > 0) {
        return clampName(fullPath);
      }
    }
  } catch {
    // Fall back to unknown if router internals are unavailable.
  }
  return "unknown";
}

function hasRouteError(router: AnyRouter): boolean {
  try {
    return router.state.matches.some(
      (match) => match.status === "error" || match.error !== undefined,
    );
  } catch {
    return false;
  }
}

/**
 * Attaches route-view and navigation latency reporting to a TanStack Router
 * instance. Records initial load latency, client-side navigation latency, and
 * abandoned navigations without ever throwing or blocking navigation.
 */
export function attachConsoleRouterAnalytics(router: AnyRouter): () => void {
  let initialHandled = false;
  let pending:
    | {
        readonly view: "load" | "navigate";
        readonly startedAt: number;
        readonly route: string;
      }
    | undefined;

  const monotonicNow = (): number =>
    activeSession?.monotonicNow() ?? defaultMonotonicNow();

  const leaveHook = (): void => {
    if (pending === undefined) return;
    const abandoned = pending;
    pending = undefined;
    recordRouteView(
      abandoned.route,
      abandoned.view,
      "abandoned",
      monotonicNow() - abandoned.startedAt,
    );
  };

  const attachedSession = activeSession;
  attachedSession?.leaveHooks.add(leaveHook);

  const unsubscribeBeforeLoad = router.subscribe("onBeforeLoad", (event) => {
    try {
      const nowMs = monotonicNow();
      if (!initialHandled) {
        pending = {
          view: "load",
          startedAt: 0,
          route: resolveRoutePattern(router),
        };
        return;
      }
      if (!event.pathChanged) return;
      if (pending !== undefined) {
        recordRouteView(
          pending.route,
          pending.view,
          "abandoned",
          nowMs - pending.startedAt,
        );
      }
      pending = {
        view: "navigate",
        startedAt: nowMs,
        route: resolveRoutePattern(router),
      };
    } catch {
      // Never interfere with router navigation.
    }
  });

  const unsubscribeResolved = router.subscribe("onResolved", (event) => {
    try {
      const route = resolveRoutePattern(router);
      if (activeSession !== undefined) activeSession.currentRoute = route;
      const outcome = hasRouteError(router) ? "error" : "usable";
      if (!initialHandled) {
        initialHandled = true;
        const startedAt = pending?.startedAt ?? 0;
        pending = undefined;
        recordRouteView(route, "load", outcome, monotonicNow() - startedAt);
        return;
      }
      if (pending !== undefined || event.pathChanged) {
        const current = pending;
        pending = undefined;
        recordRouteView(
          route,
          current?.view ?? "navigate",
          outcome,
          monotonicNow() - (current?.startedAt ?? monotonicNow()),
        );
      }
    } catch {
      // Never interfere with router navigation.
    }
  });

  try {
    if (router.state.status === "idle" && router.state.matches.length > 0) {
      initialHandled = true;
      const route = resolveRoutePattern(router);
      if (activeSession !== undefined) activeSession.currentRoute = route;
      recordRouteView(
        route,
        "load",
        hasRouteError(router) ? "error" : "usable",
        monotonicNow(),
      );
    }
  } catch {
    // Ignore pre-resolved inspection errors.
  }

  return () => {
    attachedSession?.leaveHooks.delete(leaveHook);
    unsubscribeBeforeLoad();
    unsubscribeResolved();
  };
}

export function getActiveTelemetryMonotonicNow(): number | undefined {
  return activeSession?.monotonicNow();
}

export function recordConsoleSlowApiCall(input: {
  readonly procedure: string;
  readonly outcome: "ok" | "error" | "aborted";
  readonly durationMs: number;
  readonly batchSize: number;
  readonly optional: boolean;
}): void {
  const session = activeSession;
  if (session === undefined || session.disposed) return;
  const durationMs = Math.round(input.durationMs);
  if (durationMs < SLOW_CALL_MS) return;
  enqueueEvent({
    event: "console_api_slow",
    id: generateUuidV4(),
    route: clampName(session.currentRoute),
    procedure: clampName(input.procedure),
    outcome: input.outcome,
    durationMs,
    batchSize: Math.min(
      MAX_BATCH_SIZE,
      Math.max(1, Math.round(input.batchSize)),
    ),
    optional: input.optional,
  });
}
