import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { describe, expect, test } from "vitest";
import { managedFlagInventory } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { createFlagsApp } from "./app.test-support.ts";
import { FlagsChangeBus, type FlagsChangeEvent } from "./live/change-bus.ts";
import { FlagStore } from "./store.ts";
import type { AppRouter } from "./trpc-contract.ts";

const OPERATOR = "operator@example.com";
const PROXY = "100.64.0.1";
const ORIGIN = "https://flags.example.test";

const auth = {
  machineToken: "machine-secret",
  operatorLogins: [OPERATOR],
  trustedProxyAddresses: [PROXY],
  publicOrigin: ORIGIN,
};

function harness(peer: string | null = null) {
  const store = FlagStore.open(":memory:");
  store.seedFromInventory({ kind: "system", id: "seed" });
  const changes = new FlagsChangeBus();
  const app = createFlagsApp({
    store,
    auth,
    changes,
    peerAddress: () => peer,
  });
  const client = (headers: Record<string, string>) =>
    createTRPCClient({
      router: routerType<AppRouter>(),
      links: [
        httpLink({
          url: "http://flags.test/trpc",
          headers,
          fetch: async (url, init) =>
            app.request(url instanceof Request ? url.url : url.toString(), {
              ...(init?.method === undefined ? {} : { method: init.method }),
              ...(init?.headers === undefined
                ? {}
                : { headers: new Headers(init.headers) }),
              ...(typeof init?.body === "string" ? { body: init.body } : {}),
            }),
        }),
      ],
    });
  return { store, changes, app, client };
}

const machine = {
  authorization: "Bearer machine-secret",
  "x-flags-actor": "toolkit",
};

function revision(store: FlagStore, id: string): number {
  const document = store.document(id);
  if (document === undefined) throw new Error(`${id} missing`);
  return document.revision;
}

async function codeOf(call: Promise<unknown>): Promise<string | undefined> {
  try {
    await call;
    return undefined;
  } catch (error) {
    if (!(error instanceof TRPCClientError)) throw error;
    const data: unknown = error.data;
    return typeof data === "object" && data !== null && "code" in data
      ? String(data.code)
      : undefined;
  }
}

describe("flags tRPC management API", () => {
  test("refuses a caller the identity scheme cannot name", async () => {
    const { client } = harness();
    expect(await codeOf(client({}).deployments.list.query())).toBe(
      "UNAUTHORIZED",
    );
    expect(
      await codeOf(
        client({ authorization: "Bearer wrong" }).deployments.list.query(),
      ),
    ).toBe("UNAUTHORIZED");
    expect(await codeOf(client({}).exceptions.query())).toBe("UNAUTHORIZED");
  });

  test("reads deployments, documents, flags and the reports", async () => {
    const { store, client } = harness();
    const api = client(machine);
    const listed = await api.deployments.list.query();
    expect(listed).toEqual(store.list());
    expect(
      await api.deployments.get.query({ deployment: "scout/prod" }),
    ).toEqual(store.document("scout/prod"));
    expect(
      await api.flags.get.query({
        deployment: "scout/prod",
        key: "dares_enabled",
      }),
    ).toEqual(store.flag("scout/prod", "dares_enabled"));
    expect(
      await codeOf(api.deployments.get.query({ deployment: "nope/prod" })),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        api.flags.get.query({ deployment: "scout/prod", key: "nope" }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(api.deployments.get.query({ deployment: "scout" })),
    ).toBe("BAD_REQUEST");
    const diff = await api.diff.query();
    expect(diff.deployments.map((entry) => entry.id)).toContain("scout/prod");
    const usage = await api.usage.query();
    expect(usage.deployments.map((entry) => entry.id)).toContain("scout/prod");
    const archive = await api.archive.query();
    expect(archive.deployments.length).toBeGreaterThan(0);
    const metadata = await api.deployments.metadata.query({
      deployment: "scout/prod",
    });
    expect(metadata.deployment).toBe("scout/prod");
  });

  test("writes record the machine's actor label and refuse stale or invalid writes", async () => {
    const { store, client } = harness();
    const api = client(machine);
    const before = revision(store, "scout/prod");
    const current = store.flag("scout/prod", "dares_enabled");
    if (current?.flag.type !== "boolean") {
      throw new Error("dares_enabled missing");
    }
    const flipped = { ...current.flag, default: !current.flag.default };
    expect(
      await api.deployments.applyFlags.mutate({
        deployment: "scout/prod",
        expectedRevision: before,
        flags: [flipped],
      }),
    ).toEqual({ kind: "saved", revision: before + 1 });
    const history = await api.flags.history.query({
      deployment: "scout/prod",
      key: "dares_enabled",
      limit: 1,
    });
    expect(history.entries[0]?.actor).toEqual({
      kind: "machine",
      id: "toolkit",
    });
    // The browser pages it as an infinite query, which adds a direction.
    const older = await api.flags.history.query({
      deployment: "scout/prod",
      key: "dares_enabled",
      limit: 1,
      cursor: history.nextBefore,
      direction: "forward",
    });
    expect(older.entries[0]?.action).toBe("create");

    const stale = await api.deployments.applyFlags.mutate({
      deployment: "scout/prod",
      expectedRevision: before,
      flags: [current.flag],
    });
    expect(stale).toMatchObject({ kind: "conflict", revision: before + 1 });

    const invalid = await api.deployments.applyFlags.mutate({
      deployment: "delivery/prod",
      expectedRevision: revision(store, "delivery/prod"),
      flags: [{ type: "variant", key: "delivery-lease-seconds", value: "30" }],
    });
    expect(invalid).toEqual({
      kind: "invalid",
      issues: [
        {
          key: "delivery-lease-seconds",
          path: "",
          message: "Too small: expected number to be >=60",
        },
      ],
    });
  });

  test("create-missing and retire answer with typed outcomes", async () => {
    const { store, client } = harness();
    const api = client(machine);
    const present = store.flag("scout/prod", "dares_enabled");
    if (present === undefined) throw new Error("dares_enabled missing");
    const created = await api.deployments.createMissing.mutate({
      deployment: "scout/prod",
      flags: [present.flag],
    });
    expect(created).toEqual({
      kind: "saved",
      revision: revision(store, "scout/prod"),
      created: [],
    });
    const refused = await api.deployments.retire.mutate({
      deployment: "scout/prod",
      expectedRevision: revision(store, "scout/prod"),
      keys: ["not-live"],
    });
    expect(refused).toEqual({ kind: "missing", keys: ["not-live"] });
    expect(
      await codeOf(
        api.deployments.retire.mutate({
          deployment: "nope/prod",
          expectedRevision: 1,
          keys: ["x"],
        }),
      ),
    ).toBe("NOT_FOUND");
  });

  test("an operator writes through the trusted proxy only from the console's origin", async () => {
    const { store, client } = harness(PROXY);
    const viewer = { "tailscale-user-login": OPERATOR };
    const listed = await client(viewer).deployments.list.query();
    expect(listed).toHaveLength(store.list().length);
    const current = store.flag("scout/prod", "dares_enabled");
    if (current === undefined) throw new Error("dares_enabled missing");
    const write = (headers: Record<string, string>) =>
      client(headers).deployments.applyFlags.mutate({
        deployment: "scout/prod",
        expectedRevision: current.revision,
        flags: [current.flag],
      });
    expect(await codeOf(write(viewer))).toBe("FORBIDDEN");
    expect(await write({ ...viewer, origin: ORIGIN })).toEqual({
      kind: "saved",
      revision: current.revision + 1,
    });
    expect(
      await codeOf(
        client({
          "tailscale-user-login": "stranger@example.com",
        }).deployments.list.query(),
      ),
    ).toBe("FORBIDDEN");
  });
});

describe("flags tRPC exceptions API", () => {
  test("populates metadata.exception and returns live exception states via exceptions.query", async () => {
    const { store, client } = harness();
    const api = client(machine);
    const metadata = await api.deployments.metadata.query({
      deployment: "scout/prod",
    });
    const scoutProdException = managedFlagInventory.flags.find(
      (flag) =>
        flag.type === "boolean" &&
        flag.namespace === "scout" &&
        flag.defaultOffExceptions?.some(
          (entry) => entry.environment === "prod",
        ),
    );
    if (scoutProdException === undefined) {
      throw new Error(
        "expected at least one scout/prod exception in inventory",
      );
    }
    const scoutProdWithoutException = managedFlagInventory.flags.find(
      (flag) =>
        flag.namespace === "scout" &&
        (flag.type === "variant" ||
          !flag.defaultOffExceptions?.some(
            (entry) => entry.environment === "prod",
          )),
    );
    if (scoutProdWithoutException === undefined) {
      throw new Error(
        "expected at least one scout/prod flag without a prod exception",
      );
    }

    const scoutMeta = metadata.flags.find(
      (flag) => flag.key === scoutProdException.key,
    );
    expect(scoutMeta?.exception).toBeDefined();
    expect(
      metadata.flags.find((flag) => flag.key === scoutProdWithoutException.key)
        ?.exception,
    ).toBeUndefined();

    const exceptions = await api.exceptions.query();
    const matched = exceptions.items.find(
      (item) =>
        item.deployment === "scout/prod" && item.key === scoutProdException.key,
    );
    expect(matched).toMatchObject({
      deployment: "scout/prod",
      catalog: "scout",
      stage: "prod",
      key: scoutProdException.key,
      exception: scoutMeta?.exception,
    });
    expect(matched?.betaState).not.toBeNull();

    // Turning a declared-exception flag on updates its liveState in `exceptions`.
    const beforeFlip = revision(store, "scout/prod");
    expect(
      await api.deployments.applyFlags.mutate({
        deployment: "scout/prod",
        expectedRevision: beforeFlip,
        flags: [
          {
            type: "boolean",
            key: scoutProdException.key,
            default: true,
            rollouts: [],
          },
        ],
      }),
    ).toEqual({ kind: "saved", revision: beforeFlip + 1 });
    const afterFlip = await api.exceptions.query();
    expect(
      afterFlip.items.find(
        (item) =>
          item.deployment === "scout/prod" &&
          item.key === scoutProdException.key,
      )?.liveState,
    ).toBe("on");
  });
});

describe("flags live change dispatch", () => {
  test("publishes change events for committed tRPC and REST writes and skips no-ops/refusals", async () => {
    const { store, changes, app, client } = harness();
    const api = client(machine);
    const events: FlagsChangeEvent[] = [];
    const stop = changes.subscribe((event) => {
      events.push(event);
    });
    try {
      const current = store.flag("scout/prod", "dares_enabled");
      if (current?.flag.type !== "boolean") {
        throw new Error("dares_enabled missing");
      }

      // Refused stale write publishes nothing.
      const stale = await api.deployments.applyFlags.mutate({
        deployment: "scout/prod",
        expectedRevision: current.revision - 1,
        flags: [{ ...current.flag, default: !current.flag.default }],
      });
      expect(stale.kind).toBe("conflict");
      expect(events).toEqual([]);

      // No-op createMissing publishes nothing.
      const noopCreate = await api.deployments.createMissing.mutate({
        deployment: "scout/prod",
        flags: [current.flag],
      });
      expect(noopCreate).toMatchObject({ kind: "saved", created: [] });
      expect(events).toEqual([]);

      // Committed tRPC apply publishes an apply event.
      const applied = await api.deployments.applyFlags.mutate({
        deployment: "scout/prod",
        expectedRevision: current.revision,
        flags: [{ ...current.flag, default: !current.flag.default }],
      });
      expect(applied).toEqual({
        kind: "saved",
        revision: current.revision + 1,
      });

      // Committed REST create-missing publishes a create-missing event.
      const restCreate = await app.request(
        "/v1/deployments/scout/prod/create-missing",
        {
          method: "POST",
          headers: { ...machine, "content-type": "application/json" },
          body: JSON.stringify({
            flags: [
              {
                type: "boolean",
                key: "delivery-writes-enabled",
                default: true,
                rollouts: [],
              },
            ],
          }),
        },
      );
      expect(restCreate.status).toBe(200);

      // Committed tRPC retire publishes a retire event.
      const retired = await api.deployments.retire.mutate({
        deployment: "scout/prod",
        expectedRevision: revision(store, "scout/prod"),
        keys: ["delivery-writes-enabled"],
      });
      expect(retired.kind).toBe("saved");

      expect(events).toEqual([
        {
          sequence: 1,
          deployment: "scout/prod",
          revision: current.revision + 1,
          kind: "apply",
          keys: ["dares_enabled"],
        },
        {
          sequence: 2,
          deployment: "scout/prod",
          revision: current.revision + 2,
          kind: "create-missing",
          keys: ["delivery-writes-enabled"],
        },
        {
          sequence: 3,
          deployment: "scout/prod",
          revision: current.revision + 3,
          kind: "retire",
          keys: ["delivery-writes-enabled"],
        },
      ]);
    } finally {
      stop();
    }
  });

  test("rejects unauthenticated callers on the SSE events.changes endpoint", async () => {
    const { app } = harness();
    const response = await app.request("/trpc/events.changes", {
      headers: { accept: "text/event-stream" },
    });
    expect(response.status).toBe(401);
  });
});
