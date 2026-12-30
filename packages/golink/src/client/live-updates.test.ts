import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, routerType, TRPCClientError } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { describe, expect, it, vi } from "vitest";
import type { GolinkChangeEvent } from "#shared/contract.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { connectGolinkLiveUpdates } from "./trpc.ts";

type ChangePacket =
  | { readonly type: "data"; readonly data: GolinkChangeEvent }
  | {
      readonly type: "state";
      readonly state: "connecting";
      readonly error: TRPCClientError<AppRouter> | null;
    }
  | { readonly type: "state"; readonly state: "pending"; readonly error: null };

function setupHarness() {
  const listeners: ((packet: ChangePacket) => void)[] = [];
  const onStop = vi.fn();
  const trpcClient = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      () => () =>
        observable((sub) => {
          listeners.push((result) => {
            sub.next({ result });
          });
          return onStop;
        }),
    ],
  });
  const queryClient = new QueryClient();
  const proxy = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  const invalidate = vi
    .spyOn(queryClient, "invalidateQueries")
    .mockResolvedValue();

  return {
    trpcClient,
    queryClient,
    invalidate,
    onStop,
    expectedFilters: [
      proxy.links.list.queryFilter(),
      proxy.links.history.queryFilter(),
    ],
    send(packet: ChangePacket): void {
      for (const listener of listeners) listener(packet);
    },
    listenerCount: () => listeners.length,
  };
}

describe("connectGolinkLiveUpdates", () => {
  it("invalidates directory and history queries on live events and resyncs after reconnect", () => {
    const h = setupHarness();
    const stop = connectGolinkLiveUpdates(h.queryClient, h.trpcClient);
    expect(h.listenerCount()).toBe(1);

    const steps: readonly {
      readonly packet: ChangePacket;
      readonly shouldInvalidate: boolean;
    }[] = [
      // Initial connection becoming pending does not trigger an extra resync.
      {
        packet: { type: "state", state: "pending", error: null },
        shouldInvalidate: false,
      },
      // Incoming live change invalidates list + history queries.
      {
        packet: {
          type: "data",
          data: {
            sequence: 1,
            kind: "upsert",
            short: "docs",
            actor: "jerred@sjer.red",
            occurredAt: "2026-12-30T00:00:00.000Z",
          },
        },
        shouldInvalidate: true,
      },
      // Drop connection with an error -> wait for recovery.
      {
        packet: {
          type: "state",
          state: "connecting",
          error: new TRPCClientError("network drop"),
        },
        shouldInvalidate: false,
      },
      // Reconnect after error -> full resync.
      {
        packet: { type: "state", state: "pending", error: null },
        shouldInvalidate: true,
      },
    ];

    for (const { packet, shouldInvalidate } of steps) {
      h.invalidate.mockClear();
      h.send(packet);
      if (shouldInvalidate) {
        expect(h.invalidate.mock.calls.map(([arg]) => arg)).toEqual(
          h.expectedFilters,
        );
      } else {
        expect(h.invalidate).not.toHaveBeenCalled();
      }
    }

    stop();
    expect(h.onStop).toHaveBeenCalledTimes(1);
  });
});
