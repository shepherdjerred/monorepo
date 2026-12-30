import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, TRPCClientError } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { describe, expect, it, vi } from "vitest";
import type { GolinkChangeEvent } from "#shared/contract.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { connectGolinkLiveUpdates } from "./trpc.ts";

type SubscriptionPacket =
  | {
      readonly result: {
        readonly type: "data";
        readonly data: GolinkChangeEvent;
      };
    }
  | {
      readonly result: {
        readonly type: "state";
        readonly state: "connecting";
        readonly error: TRPCClientError<AppRouter> | null;
      };
    }
  | {
      readonly result: {
        readonly type: "state";
        readonly state: "pending";
        readonly error: null;
      };
    };

describe("connectGolinkLiveUpdates", () => {
  it("invalidates directory and history queries on live events and resyncs after reconnect", () => {
    let emit: ((packet: SubscriptionPacket) => void) | undefined;
    const unsubscribe = vi.fn();
    const fakeClient = createTRPCClient<AppRouter>({
      links: [
        () => () =>
          observable((observer) => {
            emit = (packet) => {
              observer.next(packet);
            };
            return unsubscribe;
          }),
      ],
    });

    const queryClient = new QueryClient();
    const trpc = createTRPCOptionsProxy<AppRouter>({
      client: fakeClient,
      queryClient,
    });
    const invalidateSpy = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue();

    const stop = connectGolinkLiveUpdates(queryClient, fakeClient);
    expect(emit).toBeDefined();

    // Initial connection becoming pending does not trigger an extra resync.
    emit?.({ result: { type: "state", state: "pending", error: null } });
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Incoming live change invalidates list + history queries.
    emit?.({
      result: {
        type: "data",
        data: {
          sequence: 1,
          kind: "upsert",
          short: "docs",
          actor: "jerred@sjer.red",
          occurredAt: "2026-12-30T00:00:00.000Z",
        },
      },
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    expect(invalidateSpy).toHaveBeenNthCalledWith(
      1,
      trpc.links.list.queryFilter(),
    );
    expect(invalidateSpy).toHaveBeenNthCalledWith(
      2,
      trpc.links.history.queryFilter(),
    );

    invalidateSpy.mockClear();

    // Drop connection with an error, then recover -> full resync.
    emit?.({
      result: {
        type: "state",
        state: "connecting",
        error: new TRPCClientError("network drop"),
      },
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    emit?.({ result: { type: "state", state: "pending", error: null } });
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    expect(invalidateSpy).toHaveBeenNthCalledWith(
      1,
      trpc.links.list.queryFilter(),
    );
    expect(invalidateSpy).toHaveBeenNthCalledWith(
      2,
      trpc.links.history.queryFilter(),
    );

    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
