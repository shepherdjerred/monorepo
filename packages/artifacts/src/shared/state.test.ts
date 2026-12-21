import { describe, expect, test } from "vitest";
import {
  formatStateSubmissionComment,
  MAX_STATE_BYTES,
  MAX_STATE_DEPTH,
  mergeStatePatch,
  StateObjectSchema,
} from "./state.ts";

describe("StateObjectSchema", () => {
  test("accepts plain nested JSON objects within limits", () => {
    const parsed = StateObjectSchema.parse({
      decision: "keep",
      notes: "Looks clean",
      priorities: ["p0", "p1"],
      nested: { count: 3, ok: true, empty: null },
    });
    expect(parsed["decision"]).toBe("keep");
  });

  test("rejects arrays and primitives at top level", () => {
    expect(StateObjectSchema.safeParse([1, 2, 3]).success).toBe(false);
    expect(StateObjectSchema.safeParse("hello").success).toBe(false);
    expect(StateObjectSchema.safeParse(null).success).toBe(false);
  });

  test("rejects prototype pollution keys at top level and nested", () => {
    const topProto: unknown = JSON.parse('{"__proto__":{"polluted":true}}');
    expect(StateObjectSchema.safeParse(topProto).success).toBe(false);

    const nestedCtor: unknown = JSON.parse(
      '{"nested":{"constructor":{"x":1}}}',
    );
    expect(StateObjectSchema.safeParse(nestedCtor).success).toBe(false);

    const nestedPrototype: unknown = JSON.parse('{"a":[{"prototype":1}]}');
    expect(StateObjectSchema.safeParse(nestedPrototype).success).toBe(false);
  });

  test("rejects payloads exceeding MAX_STATE_DEPTH", () => {
    let cursor: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < MAX_STATE_DEPTH; i += 1) {
      cursor = { next: cursor };
    }
    expect(StateObjectSchema.safeParse(cursor).success).toBe(false);
  });

  test("rejects payloads exceeding MAX_STATE_BYTES", () => {
    const oversized = { blob: "x".repeat(MAX_STATE_BYTES) };
    expect(StateObjectSchema.safeParse(oversized).success).toBe(false);
  });

  test("rejects non-finite numbers", () => {
    expect(StateObjectSchema.safeParse({ score: Number.NaN }).success).toBe(
      false,
    );
    expect(
      StateObjectSchema.safeParse({ score: Number.POSITIVE_INFINITY }).success,
    ).toBe(false);
  });
});

describe("mergeStatePatch", () => {
  test("merges top-level keys without mutating inputs", () => {
    const base = { a: "one", b: 2 };
    const next = mergeStatePatch(base, { b: 3, c: true });
    expect(next).toEqual({ a: "one", b: 3, c: true });
    expect(base).toEqual({ a: "one", b: 2 });
  });
});

describe("formatStateSubmissionComment", () => {
  test("formats readable summary bullets and fenced JSON", () => {
    const body = formatStateSubmissionComment({
      artifactId: "00000000-0000-4000-8000-000000000001",
      revision: 3,
      summary: "Approved options A and C",
      data: { exp1: "keep", exp2: "extend" },
    });
    expect(body).toContain(
      "**Submitted responses (rev 3):** Approved options A and C",
    );
    expect(body).toContain("- `exp1`: keep");
    expect(body).toContain("```json");
    expect(body).toContain('"exp2": "extend"');
  });

  test("omits huge JSON block and points to toolkit artifacts state", () => {
    const artifactId = "00000000-0000-4000-8000-000000000002";
    const body = formatStateSubmissionComment({
      artifactId,
      revision: 1,
      data: { huge: "a".repeat(15_000) },
    });
    expect(body).not.toContain("```json");
    expect(body).toContain(`toolkit artifacts state ${artifactId} --json`);
    expect(body.length).toBeLessThan(20_000);
  });
});
