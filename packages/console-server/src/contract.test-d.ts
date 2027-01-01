/**
 * Compile-time contract type pins for `@shepherdjerred/console-server`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/console-server`
 * (`tsrs --noEmit`). Pins the identity discriminated union, event bus generics,
 * server theme/CORS contracts, and `./caller` tRPC client options.
 */

import { assertType, expectTypeOf } from "vitest";
import { createConsoleClient, type ConsoleClientOptions } from "./caller.ts";
import {
  ANONYMOUS,
  buildServerThemeCookie,
  createEventBus,
  IdentityRejectedError,
  resolveIdentity,
  type ConsoleIdentity,
  type ConsoleMachine,
  type ConsoleViewer,
  type EventBus,
  type IdentityRequest,
  type IdentityScheme,
  type ServerThemePreference,
  type TrustedProxies,
} from "./index.ts";

declare function inspectUnknown(value: unknown): void;

export function assertIdentityContracts(): void {
  expectTypeOf<ConsoleIdentity["kind"]>().toEqualTypeOf<
    "anonymous" | "viewer" | "machine"
  >();
  expectTypeOf<ConsoleViewer["displayName"]>().toEqualTypeOf<string | null>();
  expectTypeOf<ConsoleMachine["scopes"]>().toEqualTypeOf<readonly string[]>();
  expectTypeOf(ANONYMOUS).toEqualTypeOf<ConsoleIdentity>();

  expectTypeOf<IdentityRejectedError["status"]>().toEqualTypeOf<
    401 | 403 | 503
  >();
  expectTypeOf(resolveIdentity).parameters.toEqualTypeOf<
    [schemes: readonly IdentityScheme[], request: IdentityRequest]
  >();
  expectTypeOf(resolveIdentity).returns.toEqualTypeOf<
    Promise<ConsoleIdentity>
  >();
  expectTypeOf<TrustedProxies>().toEqualTypeOf<
    readonly string[] | (() => Promise<readonly string[]>)
  >();
}

export function assertExhaustiveIdentity(identity: ConsoleIdentity): string {
  switch (identity.kind) {
    case "anonymous":
      return "anonymous";
    case "viewer":
      return identity.login;
    case "machine":
      return identity.id;
    default: {
      const exhaustive: never = identity;
      return exhaustive;
    }
  }
}

export function assertEventBusAndCallerContracts(): void {
  type Frame = { readonly seq: number; readonly kind: "tick" | "done" };
  const bus = createEventBus<Frame>();
  expectTypeOf(bus).toEqualTypeOf<EventBus<Frame>>();
  expectTypeOf(bus.publish).parameters.toEqualTypeOf<[frame: Frame]>();
  expectTypeOf(bus.subscribe).returns.toEqualTypeOf<() => void>();
  expectTypeOf(bus.subscriberCount).returns.toEqualTypeOf<number>();

  expectTypeOf<ServerThemePreference>().toEqualTypeOf<
    "system" | "light" | "dark"
  >();
  expectTypeOf(buildServerThemeCookie).toBeFunction();

  expectTypeOf(createConsoleClient).toBeFunction();
  expectTypeOf<ConsoleClientOptions["url"]>().toEqualTypeOf<string>();
}

export function assertInvalidConsoleServerInputsRejected(
  identity: ConsoleIdentity,
  bus: EventBus<{ readonly seq: number }>,
): void {
  // @ts-expect-error — IdentityRejectedError only permits 401 | 403 | 503
  new IdentityRejectedError(500, "internal");

  // @ts-expect-error — login is not accessible on unnarrowed ConsoleIdentity
  inspectUnknown(identity.login);

  // @ts-expect-error — ConsoleMachine requires scopes
  assertType<ConsoleMachine>({ kind: "machine", id: "bot" });

  // @ts-expect-error — EventBus<TFrame> rejects mismatched frame payloads
  bus.publish({ seq: "not-a-number" });

  // @ts-expect-error — ConsoleClientOptions requires url
  assertType<ConsoleClientOptions>({ token: "secret" });

  // @ts-expect-error — ServerThemePreference rejects unknown theme names
  assertType<ServerThemePreference>("midnight");
}
