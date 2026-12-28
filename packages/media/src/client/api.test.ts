import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ApiError,
  commandKey,
  NotSentError,
  parseResponse,
  queryClient,
  readApi,
  STALE_TIME,
  writeApi,
  writeOutcome,
} from "./api.ts";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("queryClient defaults and tiered stale times", () => {
  it("configures tiered defaults without focus refetch storms", () => {
    expect(STALE_TIME).toEqual({
      default: 30_000,
      session: 60_000,
      moderate: 60_000,
      search: 120_000,
      plexProfiles: 120_000,
      catalog: 300_000,
      reference: 300_000,
      discover: 600_000,
    });
    expect(queryClient.getDefaultOptions().queries).toMatchObject({
      staleTime: 30_000,
      gcTime: 600_000,
      refetchOnWindowFocus: false,
      retry: false,
    });
  });
});

describe("browser command identity", () => {
  it("keeps outstanding command retry identity stable under /api/v1 and separates reads", async () => {
    vi.stubGlobal("sessionStorage", memoryStorage());
    vi.stubGlobal("document", { cookie: "media-csrf=fixture" });
    const calls: { url: string; key: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        calls.push({
          url,
          key: new Headers(init.headers).get("Idempotency-Key"),
        });
        return init.method === undefined
          ? Promise.resolve(Response.json({ status: "ready" }))
          : Promise.reject(new TypeError("Unacknowledged command"));
      }),
    );
    const input = {
      actorId: "user",
      path: "/media/film/commands",
      body: { action: "keep" },
      schema: z.object({ status: z.string() }),
    };
    await expect(writeApi(input)).rejects.toThrow("Unacknowledged");
    await expect(writeApi(input)).rejects.toThrow("Unacknowledged");
    expect(calls[0]?.url).toBe("/api/v1/media/film/commands");
    expect(calls[1]?.url).toBe("/api/v1/media/film/commands");
    expect(calls[0]?.key).toBe(calls[1]?.key);
    await expect(
      readApi("/media/film/targets/default", input.schema),
    ).resolves.toEqual({ status: "ready" });
    expect(calls[2]?.url).toBe("/api/v1/media/film/targets/default");
    expect(calls[2]?.key).toBeNull();
  });
  it("keeps a command identity through retries but separates users and generations", async () => {
    const storage = memoryStorage();
    const first = await commandKey(storage, "user", "/media/film/actions", {
      action: "keep",
      expectedVersion: 1,
    });
    expect(
      await commandKey(storage, "user", "/media/film/actions", {
        action: "keep",
        expectedVersion: 1,
      }),
    ).toEqual(first);
    const other = await commandKey(storage, "other", "/media/film/actions", {
      action: "keep",
      expectedVersion: 1,
    });
    const changed = await commandKey(storage, "user", "/media/film/actions", {
      action: "keep",
      expectedVersion: 2,
    });
    expect(other.key).not.toBe(first.key);
    expect(changed.key).not.toBe(first.key);
  });
  it("retries a lost response with the same idempotency key then retires it after success", async () => {
    vi.stubGlobal("sessionStorage", memoryStorage());
    vi.stubGlobal("document", { cookie: "media-csrf=fixture-csrf" });
    const keys: string[] = [];
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, input: RequestInit) => {
        const headers = new Headers(input.headers);
        keys.push(headers.get("Idempotency-Key") ?? "");
        expect(headers.get("X-CSRF-Token")).toBe("fixture-csrf");
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError("Connection lost after commit"))
          : Promise.resolve(Response.json({ status: "queued" }));
      }),
    );
    const input = {
      actorId: "user",
      path: "/requests",
      body: { mediaId: "film" },
      schema: z.object({ status: z.literal("queued") }),
    };
    await expect(writeApi(input)).rejects.toThrow("Connection lost");
    await expect(writeApi(input)).resolves.toEqual({ status: "queued" });
    await expect(writeApi(input)).resolves.toEqual({ status: "queued" });
    expect(keys[0]).toBe(keys[1]);
    expect(keys[1]).not.toBe(keys[2]);
  });
  it("surfaces typed conflicts and rejects malformed successful replies", async () => {
    await expect(
      parseResponse(
        Response.json(
          {
            error: {
              code: "version_conflict",
              message: "Refresh before changing this title",
            },
          },
          { status: 409 },
        ),
        z.object({ id: z.string() }),
      ),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      parseResponse(Response.json({ id: 123 }), z.object({ id: z.string() })),
    ).rejects.toThrow();
  });
});

describe("what a failed write guarantees", () => {
  it("is refused only by a 4xx answer or by a command that was never sent", () => {
    expect(writeOutcome(new ApiError("stale", "Stale", 409))).toBe("refused");
    expect(writeOutcome(new ApiError("bad", "Bad", 400))).toBe("refused");
    expect(writeOutcome(new NotSentError("Choose a file"))).toBe("refused");
  });

  it("is unknown when no usable answer came back", () => {
    expect(writeOutcome(new TypeError("Failed to fetch"))).toBe("unknown");
    expect(writeOutcome(new ApiError("down", "Down", 502))).toBe("unknown");
    expect(writeOutcome(new ApiError("down", "Down", 500))).toBe("unknown");
    expect(writeOutcome(new z.ZodError([]))).toBe("unknown");
    expect(writeOutcome(new Error("anything else"))).toBe("unknown");
  });
});
