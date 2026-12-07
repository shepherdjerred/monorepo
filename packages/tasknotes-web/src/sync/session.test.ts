import type {
  WhoamiPrincipal,
  WhoamiResponse,
} from "@shepherdjerred/facet-protocol";
import { describe, expect, expectTypeOf, test } from "vitest";
import type { z } from "zod";
import { memoryStore } from "./session-test-store.ts";
import {
  clearSession,
  loadSession,
  saveSession,
  syncEndpoint,
  verifyPrincipal,
  type WhoamiPrincipalSchema,
  type WhoamiResponseSchema,
} from "./session.ts";
import { SyncHttpError } from "./sync.ts";

describe("session", () => {
  test("uses the dev proxy for the local server", () => {
    expect(syncEndpoint("http://127.0.0.1:3000")).toBe("/api/v1/sync");
    expect(syncEndpoint("http://127.0.0.1:3000/")).toBe("/api/v1/sync");
    expect(syncEndpoint("https://tasks.example")).toBe(
      "https://tasks.example/api/v1/sync",
    );
  });

  test("remembers a session only when asked", () => {
    const stores = { local: memoryStore(), session: memoryStore() };
    saveSession(stores, {
      origin: "http://127.0.0.1:3000",
      token: "fct_secret",
      remember: false,
    });
    expect(loadSession(stores)?.token).toBe("fct_secret");
    expect(loadSession({ local: stores.local, session: memoryStore() })).toBe(
      null,
    );

    saveSession(stores, {
      origin: "http://127.0.0.1:3000",
      token: "fct_secret",
      remember: true,
    });
    expect(
      loadSession({ local: stores.local, session: memoryStore() })?.remember,
    ).toBe(true);

    clearSession(stores);
    expect(loadSession(stores)).toBeNull();
  });

  test("matches the generated WhoamiResponse protocol type and tolerates future scopes/kinds", async () => {
    expectTypeOf<
      z.output<typeof WhoamiPrincipalSchema>
    >().toEqualTypeOf<WhoamiPrincipal>();
    expectTypeOf<
      z.output<typeof WhoamiResponseSchema>
    >().toEqualTypeOf<WhoamiResponse>();

    const adminPrincipal = await verifyPrincipal({
      origin: "",
      token: "admin-token",
      fetchImpl: () =>
        Promise.resolve(
          Response.json({
            authenticated: true,
            principal: {
              kind: "admin",
              user_id: "user-1",
              actor_kind: "human",
              actor_name: "Admin",
              token_id: null,
              token_prefix: null,
              scopes: ["read", "write"],
            },
          }),
        ),
    });
    expect(adminPrincipal).toEqual({
      kind: "admin",
      user_id: "user-1",
      actor_kind: "human",
      actor_name: "Admin",
      scopes: ["read", "write"],
    });
    expect("token_id" in adminPrincipal).toBe(false);

    const futurePrincipal = await verifyPrincipal({
      origin: "",
      token: "future-token",
      fetchImpl: () =>
        Promise.resolve(
          Response.json({
            authenticated: true,
            principal: {
              kind: "service_account",
              user_id: "user-2",
              actor_kind: "automation",
              actor_name: "Nightly Exporter",
              token_id: "tok-123",
              token_prefix: "fct_abc",
              scopes: ["read", "future:export", "admin:audit"],
            },
          }),
        ),
    });
    expect(futurePrincipal).toEqual({
      kind: "service_account",
      user_id: "user-2",
      actor_kind: "automation",
      actor_name: "Nightly Exporter",
      token_id: "tok-123",
      token_prefix: "fct_abc",
      scopes: ["read", "future:export", "admin:audit"],
    });

    await expect(
      verifyPrincipal({
        origin: "",
        token: "unauth-token",
        fetchImpl: () =>
          Promise.resolve(
            Response.json({
              authenticated: false,
              principal: {
                kind: "api_token",
                user_id: "user-3",
                actor_kind: "agent",
                actor_name: "Bot",
                scopes: ["read"],
              },
            }),
          ),
      }),
    ).rejects.toBeInstanceOf(SyncHttpError);
  });
});
