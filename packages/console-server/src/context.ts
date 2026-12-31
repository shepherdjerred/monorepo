import type { Context } from "hono";
import { z } from "zod";
import type { ConsoleIdentity } from "./identity.ts";

/** What `start()` passes to every request as Hono's `c.env`. */
export type ConsoleBindings = {
  readonly peerAddress: string | null;
  /** Override Bun's idle timer for the current network request. */
  readonly setIdleTimeout?: (seconds: number) => void;
};

export type ConsoleVariables = {
  readonly requestId: string;
  /** Resolves the caller once per request, on first use. */
  readonly identity: () => Promise<ConsoleIdentity>;
  /** Overrides the metric `route` label (`static`, `spa`). */
  readonly routeLabel: string | undefined;
};

export type ConsoleEnv<
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
> = {
  Bindings: ConsoleBindings;
  Variables: ConsoleVariables & Omit<TExtraVariables, keyof ConsoleVariables>;
};

const PeerBindingsSchema = z.object({ peerAddress: z.string().nullable() });
const TimeoutBindingsSchema = z.object({
  setIdleTimeout: z.custom<(seconds: number) => void>(
    (value) => typeof value === "function",
  ),
});

/**
 * The TCP peer `start()` recorded. `app.request()` in tests passes no
 * bindings unless it sets `{ peerAddress }` as the third argument.
 */
export function peerAddressOf<
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
>(c: Context<ConsoleEnv<TExtraVariables>>): string | null {
  const env: unknown = c.env;
  return PeerBindingsSchema.safeParse(env).data?.peerAddress ?? null;
}

/** Override the native listener's idle timer when a request has a socket. */
export function setRequestIdleTimeout<
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
>(c: Context<ConsoleEnv<TExtraVariables>>, seconds: number): void {
  const env: unknown = c.env;
  TimeoutBindingsSchema.safeParse(env).data?.setIdleTimeout(seconds);
}

/** The request's identity, resolved once and shared by REST and tRPC. */
export async function identityOf(c: {
  readonly var: { readonly identity: () => Promise<ConsoleIdentity> };
}): Promise<ConsoleIdentity> {
  return await c.var.identity();
}

/** `x-request-id` from the caller, or a new UUID. */
export function requestIdOf(c: {
  readonly var: { readonly requestId: string };
}): string {
  return c.var.requestId;
}

/** Internal helper for setting a core console variable on a wider ConsoleEnv. */
export function setConsoleVariable<
  TExtraVariables extends Record<string, unknown>,
  K extends keyof ConsoleVariables,
>(
  c: Context<ConsoleEnv<TExtraVariables>>,
  key: K,
  value: ConsoleVariables[K],
): void {
  const setter: (k: K, v: ConsoleVariables[K]) => void = c.set.bind(c);
  setter(key, value);
}
