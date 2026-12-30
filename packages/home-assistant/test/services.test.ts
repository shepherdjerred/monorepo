import { afterEach, describe, expect, it, vi } from "vitest";
import { HomeAssistantRestClient } from "../src/index.ts";

describe("HomeAssistantRestClient.getServices and getLogbook", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses GET /api/services into typed domains", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json([
        {
          domain: "light",
          services: {
            turn_on: {
              name: "Turn on",
              description: "Turn on one or more lights.",
              fields: { brightness_pct: { description: "0-100" } },
            },
          },
        },
      ]),
    );

    const client = new HomeAssistantRestClient({
      baseUrl: "https://ha.example.test",
      token: "test-token",
    });
    const services = await client.getServices();

    expect(fetchMock).toHaveBeenCalledWith(
      "https://ha.example.test/api/services",
      expect.objectContaining({ method: "GET" }),
    );
    expect(services).toHaveLength(1);
    expect(services[0]?.domain).toBe("light");
    expect(services[0]?.services["turn_on"]?.name).toBe("Turn on");
  });

  it("omits entity query parameter in getLogbook when entityId is undefined", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json([
        {
          when: "2026-12-27T18:00:00+00:00",
          entity_id: "light.office",
          state: "on",
        },
      ]),
    );

    const client = new HomeAssistantRestClient({
      baseUrl: "https://ha.example.test",
      token: "test-token",
    });
    const start = new Date("2026-12-27T17:00:00.000Z");
    const end = new Date("2026-12-27T19:00:00.000Z");
    const entries = await client.getLogbook(undefined, start, end);

    expect(entries).toHaveLength(1);
    const rawUrl = fetchMock.mock.calls[0]?.[0];
    const calledUrl = typeof rawUrl === "string" ? rawUrl : "";
    expect(calledUrl).toContain("/api/logbook/2026-12-27T17:00:00.000Z?");
    expect(calledUrl).not.toContain("entity=");
  });
});
