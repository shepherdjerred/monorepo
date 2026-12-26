import { describe, expect, test } from "vitest";
import {
  parseErrorsDsn,
  sendErrorCheckIn,
} from "@shepherdjerred/bugsink-config/server";

describe("sendErrorCheckIn", () => {
  test("parses valid DSNs and rejects malformed ones", () => {
    expect(parseErrorsDsn("https://pub123@logging.sjer.red/42")).toEqual({
      origin: "https://logging.sjer.red",
      publicKey: "pub123",
      projectId: 42,
    });
    expect(parseErrorsDsn("https://logging.sjer.red/42")).toBeNull();
    expect(
      parseErrorsDsn("https://pub123@logging.sjer.red/not-a-num"),
    ).toBeNull();
    expect(parseErrorsDsn("not a url")).toBeNull();
  });

  test("posts startup check-in with DSN auth header", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody = "";
    const ok = await sendErrorCheckIn({
      dsn: "https://key99@logging.sjer.red/7",
      component: "hub",
      release: "2026.12.26",
      environment: "production",
      fetchImpl: (url, init) => {
        seenUrl = url;
        const headers = new Headers(init?.headers);
        seenAuth = headers.get("X-Sentry-Auth") ?? "";
        seenBody = typeof init?.body === "string" ? init.body : "";
        return Promise.resolve(new Response("{}", { status: 201 }));
      },
    });
    expect(ok).toBe(true);
    expect(seenUrl).toBe("https://logging.sjer.red/api/7/check-ins");
    expect(seenAuth).toBe("Sentry sentry_version=7, sentry_key=key99");
    expect(JSON.parse(seenBody)).toEqual({
      component: "hub",
      release: "2026.12.26",
      environment: "production",
    });
  });

  test("fails open without throwing when network fails or release is missing", async () => {
    expect(
      await sendErrorCheckIn({
        dsn: "https://key99@logging.sjer.red/7",
        component: "hub",
        release: undefined,
      }),
    ).toBe(false);

    expect(
      await sendErrorCheckIn({
        dsn: "https://key99@logging.sjer.red/7",
        component: "hub",
        release: "1.0.0",
        fetchImpl: () => Promise.reject(new Error("ECONNREFUSED")),
      }),
    ).toBe(false);
  });
});
