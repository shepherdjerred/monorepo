/**
 * Lightweight MAIN-world passive capture hook injected at `document_start`
 * on declared first-party sites. Kept dependency-free so the IIFE bundle
 * remains tiny and never alters host page behavior.
 */

import {
  installFetchHook,
  installXhrHook,
  type HookNetworkEntry,
} from "./page-hook-network.ts";

const REQUEST_EVENT = "bf:page-hook:request";
const RESPONSE_EVENT = "bf:page-hook:response";
const MAX_CONSOLE = 500;
const MAX_NETWORK = 200;
const MAX_MSG_CHARS = 2048;
const GUARD_KEY = "__browserFeedbackHookInstalled__";

type HookConsoleLevel =
  | "log"
  | "info"
  | "warn"
  | "error"
  | "debug"
  | "exception"
  | "rejection";

type HookConsoleEntry = {
  timestamp: string;
  level: HookConsoleLevel;
  message: string;
  stack?: string;
  source?: string;
};

type HookBuffers = {
  readonly pushConsole: (entry: HookConsoleEntry) => void;
  readonly pushNetwork: (entry: HookNetworkEntry) => void;
  readonly nextSeq: () => number;
};

function clampString(value: string, maxChars: number): string {
  return value.length <= maxChars
    ? value
    : `${value.slice(0, maxChars - 14)}… [truncated]`;
}

function serializeArg(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return String(value);
  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }
  if (depth >= 2) return "[Object]";
  try {
    const seen = new WeakSet<object>();
    const serialized = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "bigint") return `${item.toString()}n`;
      if (typeof item === "object" && item !== null) {
        if (seen.has(item)) return "[Circular]";
        seen.add(item);
      }
      return item;
    });
    return typeof serialized === "string"
      ? serialized
      : Object.prototype.toString.call(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function findErrorInArgs(args: readonly unknown[]): Error | undefined {
  for (const arg of args) {
    if (arg instanceof Error) return arg;
  }
  return undefined;
}

function pushHookDebug(
  buffers: HookBuffers,
  label: string,
  error: unknown,
): void {
  const detail = error instanceof Error ? error.message : String(error);
  buffers.pushConsole({
    timestamp: new Date().toISOString(),
    level: "debug",
    message: `[${label}: ${detail}]`,
  });
}

function installConsoleHook(buffers: HookBuffers): void {
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  for (const method of methods) {
    const original = console[method];
    if (typeof original !== "function") continue;
    const wrapped = (...args: unknown[]): void => {
      try {
        const message = clampString(
          args.map((arg) => serializeArg(arg)).join(" "),
          MAX_MSG_CHARS,
        );
        const errArg = findErrorInArgs(args);
        buffers.pushConsole({
          timestamp: new Date().toISOString(),
          level: method,
          message,
          ...(errArg?.stack === undefined
            ? {}
            : { stack: clampString(errArg.stack, MAX_MSG_CHARS) }),
        });
      } catch (error: unknown) {
        pushHookDebug(buffers, "hook serialization error", error);
      }
      Reflect.apply(original, console, args);
    };
    const descriptor = Object.getOwnPropertyDescriptor(console, method);
    if (descriptor === undefined || descriptor.writable === true) {
      try {
        console[method] = wrapped;
      } catch (error: unknown) {
        pushHookDebug(
          buffers,
          `hook attach skipped for console.${method}`,
          error,
        );
      }
    }
  }
}

function installErrorHooks(buffers: HookBuffers): void {
  globalThis.addEventListener("error", (event: ErrorEvent) => {
    const errObj = event.error instanceof Error ? event.error : undefined;
    const source =
      event.filename.length > 0
        ? `${event.filename}:${String(event.lineno)}:${String(event.colno)}`
        : undefined;
    const message =
      event.message.length > 0
        ? event.message
        : (errObj?.message ?? "Uncaught error");
    buffers.pushConsole({
      timestamp: new Date().toISOString(),
      level: "exception",
      message: clampString(message, MAX_MSG_CHARS),
      ...(errObj?.stack === undefined
        ? {}
        : { stack: clampString(errObj.stack, MAX_MSG_CHARS) }),
      ...(source === undefined ? {} : { source }),
    });
  });

  globalThis.addEventListener(
    "unhandledrejection",
    (event: PromiseRejectionEvent) => {
      const reason: unknown = event.reason;
      const errObj = reason instanceof Error ? reason : undefined;
      buffers.pushConsole({
        timestamp: new Date().toISOString(),
        level: "rejection",
        message: clampString(
          errObj === undefined
            ? serializeArg(reason)
            : `${errObj.name}: ${errObj.message}`,
          MAX_MSG_CHARS,
        ),
        ...(errObj?.stack === undefined
          ? {}
          : { stack: clampString(errObj.stack, MAX_MSG_CHARS) }),
      });
    },
  );
}

function installPageHook(): void {
  if (Reflect.get(globalThis, GUARD_KEY) === true) return;
  Reflect.set(globalThis, GUARD_KEY, true);

  const consoleBuffer: HookConsoleEntry[] = [];
  const networkBuffer: HookNetworkEntry[] = [];
  let seq = 0;

  const buffers: HookBuffers = {
    pushConsole(entry) {
      consoleBuffer.push(entry);
      if (consoleBuffer.length > MAX_CONSOLE) {
        consoleBuffer.splice(0, consoleBuffer.length - MAX_CONSOLE);
      }
    },
    pushNetwork(entry) {
      networkBuffer.push(entry);
      if (networkBuffer.length > MAX_NETWORK) {
        networkBuffer.splice(0, networkBuffer.length - MAX_NETWORK);
      }
    },
    nextSeq() {
      seq += 1;
      return seq;
    },
  };

  installConsoleHook(buffers);
  installErrorHooks(buffers);
  installFetchHook(buffers);
  installXhrHook(buffers);

  globalThis.addEventListener(REQUEST_EVENT, (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail: unknown = event.detail;
    if (typeof detail !== "object" || detail === null) return;
    const requestId: unknown = Reflect.get(detail, "requestId");
    if (typeof requestId !== "string" || requestId.length === 0) return;
    globalThis.dispatchEvent(
      new CustomEvent(RESPONSE_EVENT, {
        detail: {
          requestId,
          console: [...consoleBuffer],
          network: [...networkBuffer],
        },
      }),
    );
  });
}

installPageHook();
