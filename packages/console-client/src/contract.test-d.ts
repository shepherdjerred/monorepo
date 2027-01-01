/**
 * Compile-time contract type pins for `@shepherdjerred/console-client`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/console-client`
 * (`tsrs --noEmit`). Pins the federated search/rail-status Zod schemas,
 * client utilities, and `./vite` configuration contract.
 */

import { assertType, expectTypeOf } from "vitest";
import type { UserConfig } from "vite";
import type { z } from "zod";
import {
  fetchHubFederatedSearch,
  fetchHubRailStatus,
  toRailStatusMap,
  trpcErrorCode,
  trpcErrorMessage,
  type HubFederatedSearchItem,
  type HubFederatedSearchItemSchema,
  type HubFederatedSearchResponse,
  type HubFederatedSearchResponseSchema,
  type HubFetch,
  type HubRailStatusEntry,
  type HubRailStatusEntrySchema,
  type HubRailStatusMap,
  type HubRailStatusResponseSchema,
  type HubSearchOptions,
} from "./index.ts";
import {
  createConsoleViteConfig,
  type ConsoleViteConfigOptions,
} from "./vite-config.ts";

export function assertHubSearchAndClientContracts(): void {
  expectTypeOf<
    z.infer<typeof HubFederatedSearchItemSchema>
  >().toEqualTypeOf<HubFederatedSearchItem>();
  expectTypeOf<
    z.infer<typeof HubFederatedSearchResponseSchema>
  >().toEqualTypeOf<HubFederatedSearchResponse>();
  expectTypeOf<
    z.infer<typeof HubRailStatusEntrySchema>
  >().toEqualTypeOf<HubRailStatusEntry>();
  expectTypeOf<HubRailStatusEntry["tone"]>().toEqualTypeOf<
    "ok" | "info" | "warning" | "error"
  >();
  expectTypeOf<
    z.infer<typeof HubRailStatusResponseSchema>["consoles"]
  >().toEqualTypeOf<Record<string, HubRailStatusEntry>>();

  expectTypeOf<typeof fetchHubFederatedSearch>().toEqualTypeOf<
    (
      query: string,
      options?: HubSearchOptions,
    ) => Promise<HubFederatedSearchResponse>
  >();
  expectTypeOf(fetchHubRailStatus).toBeFunction();
  expectTypeOf(toRailStatusMap).toBeFunction();
  expectTypeOf<HubRailStatusMap>().toEqualTypeOf<
    Readonly<Record<string, HubRailStatusEntry>>
  >();

  expectTypeOf(trpcErrorCode).returns.toEqualTypeOf<string | undefined>();
  expectTypeOf(trpcErrorMessage).returns.toEqualTypeOf<string>();
}

export function assertConsoleViteContracts(): void {
  expectTypeOf<typeof createConsoleViteConfig>().toEqualTypeOf<
    (options?: ConsoleViteConfigOptions) => UserConfig
  >();
}

export async function assertInvalidConsoleClientInputsRejected(): Promise<void> {
  // @ts-expect-error — HubRailStatusEntry.tone rejects "critical"
  assertType<HubRailStatusEntry>({ tone: "critical" });

  // @ts-expect-error — fetchHubFederatedSearch requires string query
  await fetchHubFederatedSearch(42);

  // @ts-expect-error — HubFetch must return Promise<Response>
  assertType<HubFetch>(() => Promise.resolve("not-a-response"));

  // @ts-expect-error — ConsoleViteConfigOptions.port must be a number
  createConsoleViteConfig({ port: "5173" });

  // @ts-expect-error — server option omits host/port/strictPort/proxy
  createConsoleViteConfig({ server: { host: "0.0.0.0" } });
}
