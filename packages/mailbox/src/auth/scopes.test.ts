import { describe, expect, test } from "vitest";
import {
  assertMoveScope,
  extractBearerToken,
  hashBearerToken,
  hasMoveScope,
  InMemoryConsumerTokenStore,
  InsufficientScopeError,
  verifyBearerToken,
} from "./scopes.ts";

describe("consumer bearer token scopes", () => {
  test("verifies active tokens and rejects revoked or unknown tokens", async () => {
    const store = new InMemoryConsumerTokenStore();
    store.registerPlaintextToken({
      consumerId: "finance",
      rawToken: "fin-secret-token",
      scope: "read_only",
    });
    store.registerPlaintextToken({
      consumerId: "antispam",
      rawToken: "spam-secret-token",
      scope: "read_move_only",
    });

    expect(extractBearerToken("Bearer fin-secret-token")).toBe(
      "fin-secret-token",
    );
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(hashBearerToken("fin-secret-token")).toMatch(/^[0-9a-f]{64}$/u);

    const finance = await verifyBearerToken("Bearer fin-secret-token", store);
    expect(finance).toEqual({ consumerId: "finance", scope: "read_only" });

    const antispam = await verifyBearerToken("Bearer spam-secret-token", store);
    expect(antispam).toEqual({
      consumerId: "antispam",
      scope: "read_move_only",
    });

    expect(await verifyBearerToken("Bearer unknown", store)).toBeNull();

    store.revokeByPlaintextToken("fin-secret-token");
    expect(
      await verifyBearerToken("Bearer fin-secret-token", store),
    ).toBeNull();
  });

  test("strictly enforces read_move_only scope for move actions", () => {
    const finance = { consumerId: "finance", scope: "read_only" } as const;
    const antispam = {
      consumerId: "antispam",
      scope: "read_move_only",
    } as const;

    expect(hasMoveScope(finance)).toBe(false);
    expect(() => {
      assertMoveScope(finance);
    }).toThrow(InsufficientScopeError);

    expect(hasMoveScope(antispam)).toBe(true);
    expect(() => {
      assertMoveScope(antispam);
    }).not.toThrow();
  });
});
