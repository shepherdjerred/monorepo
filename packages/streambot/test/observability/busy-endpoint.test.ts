import { describe, expect, test } from "vitest";
import {
  busyResponse,
  setActiveRoomSource,
} from "@shepherdjerred/streambot/observability/metrics-http.ts";

describe("GET /busy", () => {
  test("answers 503 until the session manager names its rooms, then their count", async () => {
    const before = busyResponse();
    expect(before.status).toBe(503);

    let active = 2;
    setActiveRoomSource(() => active);
    const busy = busyResponse();
    expect(busy.status).toBe(200);
    expect(busy.headers.get("content-type")).toContain("application/json");
    expect(await busy.json()).toEqual({ active: 2 });

    active = 0;
    expect(await busyResponse().json()).toEqual({ active: 0 });
  });
});
