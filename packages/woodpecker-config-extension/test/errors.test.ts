import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { parseSignedPayload, registerErrorBoundary } from "#src/errors.ts";

describe("configuration errors", () => {
  test("rejects malformed JSON without treating it as a service failure", () => {
    expect(parseSignedPayload("{")).toBeUndefined();
    expect(parseSignedPayload('{"key":1}')).toEqual({ key: 1 });
  });

  test("reports unexpected failures without exposing their details", async () => {
    const reported: unknown[] = [];
    const app = new Hono();
    registerErrorBoundary(app, (error) => reported.push(error));
    app.get("/failure", () => {
      throw new Error("private diagnostic");
    });
    const response = await app.request("/failure");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal server error" });
    expect(reported).toHaveLength(1);
  });
});
