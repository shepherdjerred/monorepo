import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createFlagsServer } from "./app.ts";
import { FlagStore } from "./store.ts";
import { flagsRouter } from "./trpc-router.ts";

/**
 * The management identity scheme answers an unnamed request (no credential,
 * not from the trusted proxy) as anonymous so `evaluation.snapshot` can serve
 * the repo worker. These tests walk every route and procedure the management
 * listener actually registers, so a route added later is covered without
 * editing a list here.
 */

const auth = {
  machineToken: "machine-secret",
  operatorLogins: ["operator@example.com"],
  trustedProxyAddresses: ["100.64.0.1"],
  publicOrigin: "https://flags.example.test",
};

/** REST routes that are credentialless by design (the consumer reads). */
const CREDENTIALLESS_REST = new Set([
  "GET /v1/deployments/:catalog/:stage/snapshot",
  "POST /v1/evaluate",
]);

/** The one procedure anonymous may call. */
const CREDENTIALLESS_PROCEDURES = new Set(["evaluation.snapshot"]);

/** The kind every built procedure records at runtime. */
const ProcedureDefSchema = z.object({
  type: z.enum(["query", "mutation", "subscription"]),
});

const PARAMS: Readonly<Record<string, string>> = {
  catalog: "scout",
  stage: "prod",
  key: "dares_enabled",
};

function server() {
  const store = FlagStore.open(":memory:");
  store.seedFromInventory({ kind: "system", id: "seed" });
  const { app } = createFlagsServer({ store, auth });
  // No `peerAddress`: the request is not from the trusted proxy.
  const send = async (path: string, init?: RequestInit) =>
    app.request(
      new Request(new URL(path, "http://flags.test"), init),
      undefined,
      {
        peerAddress: null,
      },
    );
  return { app, send };
}

function concrete(path: string): string {
  return path.replaceAll(/:([a-z]+)/gu, (_match, name: string) => {
    const value = PARAMS[name];
    if (value === undefined)
      throw new Error(`no sample for :${name} in ${path}`);
    return value;
  });
}

describe("management listener refuses anonymous callers", () => {
  test("every registered /v1 REST route answers 401, except the credentialless reads", async () => {
    const { app, send } = server();
    const routes = [
      ...new Set(
        app.routes
          // `ALL` entries are middleware and the tRPC mount, not REST routes.
          .filter(
            (route) => route.method !== "ALL" && route.path.startsWith("/v1/"),
          )
          .map((route) => `${route.method} ${route.path}`),
      ),
    ];
    // Guards the derivation itself: the management API is registered.
    expect(routes.length).toBeGreaterThanOrEqual(12);
    expect(routes).toEqual(expect.arrayContaining([...CREDENTIALLESS_REST]));

    for (const route of routes) {
      const [method = "", path = ""] = route.split(" ");
      const response = await send(concrete(path), {
        method,
        ...(method === "GET"
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                deployment: "scout/prod",
                key: "dares_enabled",
              }),
            }),
      });
      if (CREDENTIALLESS_REST.has(route)) {
        expect(response.status, route).not.toBe(401);
      } else {
        expect(response.status, route).toBe(401);
        expect(await response.json(), route).toEqual({
          error: "authenticated private ingress required",
        });
      }
    }
  });

  test("every management tRPC procedure answers 401, except evaluation.snapshot", async () => {
    const { send } = server();
    const procedures = Object.entries(flagsRouter._def.procedures);
    expect(procedures.length).toBeGreaterThanOrEqual(12);
    expect(procedures.map(([path]) => path)).toEqual(
      expect.arrayContaining([...CREDENTIALLESS_PROCEDURES]),
    );

    for (const [path, procedure] of procedures) {
      const input = JSON.stringify({ deployment: "scout/prod" });
      const response =
        ProcedureDefSchema.parse(Reflect.get(procedure, "_def")).type ===
        "query"
          ? await send(`/trpc/${path}?input=${encodeURIComponent(input)}`)
          : await send(`/trpc/${path}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: input,
            });
      if (CREDENTIALLESS_PROCEDURES.has(path)) {
        expect(response.status, path).toBe(200);
      } else {
        expect(response.status, path).toBe(401);
        expect(await response.json(), path).toMatchObject({
          error: {
            message: "authenticated private ingress required",
            data: { code: "UNAUTHORIZED" },
          },
        });
      }
    }
  });
});
