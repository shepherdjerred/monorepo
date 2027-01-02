import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import {
  createFailedRequestReporter,
  failedRequestHandlers,
} from "@shepherdjerred/errors-config/browser-failures";
import { z } from "zod";
import { UserSchema } from "#shared/contract.ts";
import { SessionBoundary } from "./session.ts";

/**
 * Tiered TanStack Query freshness windows across the client.
 *
 * `SessionBoundary.publish` still cancels and purges every cached query on
 * identity, role, restriction, or version changes.
 */
export const STALE_TIME = {
  default: 30_000,
  session: 60_000,
  moderate: 60_000,
  search: 2 * 60_000,
  plexProfiles: 2 * 60_000,
  catalog: 5 * 60_000,
  reference: 5 * 60_000,
  discover: 10 * 60_000,
} as const;

const GC_TIME_MS = 10 * 60_000;

const onFailedRequest = failedRequestHandlers(
  createFailedRequestReporter((error) => error instanceof NotSentError),
);

export const queryClient = new QueryClient({
  queryCache: new QueryCache(onFailedRequest.query),
  mutationCache: new MutationCache(onFailedRequest.mutation),
  defaultOptions: {
    queries: {
      staleTime: STALE_TIME.default,
      gcTime: GC_TIME_MS,
      refetchOnWindowFocus: false,
      retry: false,
    },
    mutations: { retry: false },
  },
});
export const sessionBoundary = new SessionBoundary(queryClient);

const QUEUED_TITLE_COMMAND_WINDOW_MS = 90_000;
const queuedTitleCommands = new Map<string, number>();

/** Keep polling a title page briefly after queueing a command (e.g. grab or profile change) on an already-available item until the worker picks it up. */
export function markTitleCommandQueued(
  mediaId: string,
  now = Date.now(),
): void {
  queuedTitleCommands.set(mediaId, now + QUEUED_TITLE_COMMAND_WINDOW_MS);
}

export function clearQueuedTitleCommand(mediaId: string): void {
  queuedTitleCommands.delete(mediaId);
}

export function hasQueuedTitleCommand(
  mediaId: string,
  now = Date.now(),
): boolean {
  const until = queuedTitleCommands.get(mediaId);
  if (until === undefined) return false;
  if (until <= now) {
    queuedTitleCommands.delete(mediaId);
    return false;
  }
  return true;
}

const ErrorResponseSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * A command the page stopped before sending, so nothing was ever asked of the
 * server. Throw it for a precondition checked locally.
 */
export class NotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotSentError";
  }
}

/**
 * What a failed command guarantees about the server, by the one rule every
 * page shares:
 *
 * - `refused`: the page never sent it, or the server answered with a 4xx. A
 *   command runs in one transaction with its idempotency record, so a refusal
 *   wrote nothing.
 * - `unknown`: anything else, such as a dropped connection, a lost or
 *   unreadable response, or a server failure. The server may have saved the
 *   change before the answer was lost, so the page must not say it did not.
 */
export function writeOutcome(error: Error): "refused" | "unknown" {
  if (error instanceof NotSentError) return "refused";
  return error instanceof ApiError && error.status >= 400 && error.status < 500
    ? "refused"
    : "unknown";
}

export async function readApi<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const session = sessionBoundary.capture();
  try {
    const response = await fetch(`/api/v1${path}`, {
      credentials: "same-origin",
      signal: session.signal,
    });
    return await parseResponse(response, schema);
  } finally {
    session.assertCurrent();
  }
}

export async function readSession() {
  const session = sessionBoundary.capture();
  try {
    const user = await readApi("/me", UserSchema);
    sessionBoundary.publish(user, session.generation, "refresh");
    return user;
  } catch (error) {
    session.assertCurrent();
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    sessionBoundary.publish(null, session.generation, "refresh");
    return null;
  }
}

export async function parseResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T> {
  if (!response.ok) {
    const failure = ErrorResponseSchema.safeParse(await response.json());
    if (!failure.success)
      throw new ApiError(
        "invalid_response",
        "The server returned an unreadable response. Please retry.",
        response.status,
      );
    throw new ApiError(
      failure.data.error.code,
      failure.data.error.message,
      response.status,
    );
  }
  return schema.parse(await response.json());
}

type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const transientCommands = new Map<string, string>();
const transientStorage: StoragePort = {
  getItem: (key) => transientCommands.get(key) ?? null,
  setItem: (key, value) => {
    transientCommands.set(key, value);
  },
  removeItem: (key) => {
    transientCommands.delete(key);
  },
};

/** Retain a command's key until an acknowledged success, including across reloads. */
export async function commandKey(
  storage: StoragePort,
  actorId: string,
  path: string,
  body: unknown,
): Promise<{ storageKey: string; key: string }> {
  const identity = new TextEncoder().encode(
    JSON.stringify({ actorId, path, body }),
  );
  const digest = await crypto.subtle.digest("SHA-256", identity);
  const fingerprint = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  const storageKey = `media.command.${fingerprint}`;
  const previous = storage.getItem(storageKey);
  if (previous !== null) return { storageKey, key: previous };
  const key = crypto.randomUUID();
  storage.setItem(storageKey, key);
  return { storageKey, key };
}

function csrfToken(): string {
  const entry = document.cookie
    .split("; ")
    .find(
      (item) =>
        item.startsWith("__Host-media-csrf=") || item.startsWith("media-csrf="),
    );
  if (entry === undefined)
    throw new ApiError(
      "csrf_missing",
      "Your session needs to be refreshed. Reload and sign in again.",
      401,
    );
  return decodeURIComponent(entry.slice(entry.indexOf("=") + 1));
}

export async function writeApi<T>(input: {
  actorId: string;
  path: string;
  body: unknown;
  schema: z.ZodType<T>;
  method?: "POST" | "PATCH" | "PUT" | "DELETE";
  /** Secret-bearing forms retain retry identity only in memory, never browser storage. */
  sensitive?: boolean;
}): Promise<T> {
  const session = sessionBoundary.capture(input.actorId);
  const storage = input.sensitive === true ? transientStorage : sessionStorage;
  const command = await commandKey(
    storage,
    input.actorId,
    input.path,
    input.body,
  );
  session.assertCurrent();
  try {
    const response = await fetch(`/api/v1${input.path}`, {
      method: input.method ?? "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken(),
        "Idempotency-Key": command.key,
      },
      body: JSON.stringify(input.body),
      signal: session.signal,
    });
    const result = await parseResponse(response, input.schema);
    session.assertCurrent();
    storage.removeItem(command.storageKey);
    return result;
  } finally {
    session.assertCurrent();
  }
}

export async function authPost<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const session = sessionBoundary.capture();
  try {
    const response = await fetch(`/api/v1/auth${path}`, {
      method: "POST",
      credentials: "same-origin",
      signal: session.signal,
    });
    return await parseResponse(response, schema);
  } finally {
    session.assertCurrent();
  }
}

const LoginPollSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({
    status: z.literal("authenticated"),
    user: UserSchema,
    csrfToken: z.string(),
  }),
]);

export async function pollPlexLogin(id: string) {
  const session = sessionBoundary.capture();
  const result = await authPost(
    `/plex/poll/${encodeURIComponent(id)}`,
    LoginPollSchema,
  );
  session.assertCurrent();
  if (result.status === "authenticated")
    sessionBoundary.publish(result.user, session.generation, "login");
  return result;
}

export async function logout(): Promise<void> {
  const session = sessionBoundary.capture();
  const response = await fetch("/api/v1/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-CSRF-Token": csrfToken() },
    signal: session.signal,
  });
  session.assertCurrent();
  if (!response.ok)
    throw new ApiError(
      "logout_failed",
      "Could not sign out. Please retry.",
      response.status,
    );
  sessionBoundary.publish(null, session.generation, "logout");
}
