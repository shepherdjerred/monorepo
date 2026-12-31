import { createTRPCClient, routerType, TRPCClientError } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { FlagsChangeEvent } from "@shepherdjerred/flags/live/change-bus.ts";
import type { AppRouter } from "@shepherdjerred/flags/trpc-contract.ts";
import { connectFlagsLiveUpdates, createFlagsData } from "./api.ts";
import { refuse, stubFlagsApi } from "./flags-api.test-support.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a refused refresh discards cached flag data until a new success", async () => {
  const answers: (() => unknown)[] = [
    () => ({ revision: 1 }),
    () => refuse("INTERNAL_SERVER_ERROR", "Temporary failure"),
    () => refuse("FORBIDDEN", "operator identity is not authorized"),
    () => refuse("INTERNAL_SERVER_ERROR", "Retry failed"),
    () => ({ revision: 2 }),
  ];
  stubFlagsApi(() => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error("no answer left");
    return answer();
  });
  const { queryClient, trpcClient } = createFlagsData();
  const queryKey = ["flags-test"];
  const read = () =>
    queryClient.query({
      queryKey,
      queryFn: () =>
        trpcClient.deployments.get.query({ deployment: "scout/prod" }),
      staleTime: 0,
    });

  await expect(read()).resolves.toEqual({ revision: 1 });
  await expect(read()).rejects.toThrow("Temporary failure");
  expect(queryClient.getQueryData(queryKey)).toEqual({ revision: 1 });
  await expect(read()).rejects.toThrow("operator identity is not authorized");
  await expect(read()).rejects.toThrow("Retry failed");
  expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  await expect(read()).resolves.toEqual({ revision: 2 });
});

test("connectFlagsLiveUpdates invalidates affected queries on change events and resyncs after reconnect", () => {
  let emit:
    | ((
        packet:
          | {
              readonly result: {
                readonly type: "data";
                readonly data: FlagsChangeEvent;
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
            },
      ) => void)
    | undefined;
  const unsubscribe = vi.fn();
  const fakeClient = createTRPCClient({
    router: routerType<AppRouter>(),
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

  const { queryClient } = createFlagsData(fakeClient);
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: fakeClient,
    queryClient,
  });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

  const disconnect = connectFlagsLiveUpdates(queryClient, fakeClient);
  expect(emit).toBeDefined();

  emit?.({
    result: {
      type: "data",
      data: {
        sequence: 1,
        deployment: "scout/prod",
        revision: 5,
        kind: "apply",
        keys: ["dares_enabled"],
      },
    },
  });
  const applyKeys = invalidateSpy.mock.calls.map(
    ([filter]) => filter?.queryKey,
  );
  expect(applyKeys).toContainEqual(trpc.deployments.list.queryKey());
  expect(applyKeys).toContainEqual(
    trpc.deployments.get.queryKey({ deployment: "scout/prod" }),
  );
  expect(applyKeys).toContainEqual(
    trpc.deployments.metadata.queryKey({ deployment: "scout/prod" }),
  );
  expect(applyKeys).toContainEqual(
    trpc.flags.get.queryKey({ deployment: "scout/prod", key: "dares_enabled" }),
  );
  expect(applyKeys).toContainEqual(
    trpc.flags.history.infiniteQueryKey({
      deployment: "scout/prod",
      key: "dares_enabled",
    }),
  );
  expect(applyKeys).toContainEqual(trpc.diff.queryKey());
  expect(applyKeys).toContainEqual(trpc.exceptions.queryKey());
  expect(applyKeys).not.toContainEqual(trpc.archive.queryKey());

  invalidateSpy.mockClear();
  emit?.({
    result: {
      type: "data",
      data: {
        sequence: 2,
        deployment: "scout/prod",
        revision: 6,
        kind: "retire",
        keys: ["old_flag"],
      },
    },
  });
  const retireKeys = invalidateSpy.mock.calls.map(
    ([filter]) => filter?.queryKey,
  );
  expect(retireKeys).toContainEqual(trpc.archive.queryKey());

  invalidateSpy.mockClear();
  emit?.({
    result: {
      type: "state",
      state: "connecting",
      error: new TRPCClientError("dropped"),
    },
  });
  expect(invalidateSpy).not.toHaveBeenCalled();
  emit?.({
    result: {
      type: "state",
      state: "pending",
      error: null,
    },
  });
  const resyncKeys = invalidateSpy.mock.calls.map(
    ([filter]) => filter?.queryKey,
  );
  expect(resyncKeys).toContainEqual(trpc.flags.history.queryKey());
  expect(resyncKeys).toContainEqual(trpc.archive.queryKey());

  disconnect();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
