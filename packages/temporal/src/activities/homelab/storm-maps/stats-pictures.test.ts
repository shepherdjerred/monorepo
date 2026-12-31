import { ApplicationFailure } from "@temporalio/common";
import { expect, test } from "vitest";
import { stormStatsPictures } from "./stats-pictures.ts";

const picture = {
  id: "world-frontier",
  kind: "world" as const,
  map: "frontier",
  name: "frontier",
  bounds: { minX: -8, minZ: -8, maxX: 8, maxZ: 8 },
  width: 16,
  height: 16,
  capturedAt: "2026-12-30T10:50:00.000Z",
  sourceDigest: "a".repeat(64),
  coverage: 0.78,
};

function client(response: Response) {
  const requests: Request[] = [];
  const store = stormStatsPictures({
    env: {
      STORM_STATS_INGEST_URL: "http://stats.internal:7422",
      STORM_STATS_INGEST_TOKEN: "test-token",
    },
    fetchFn: Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        requests.push(
          new Request(
            input instanceof Request ? input.url : String(input),
            init,
          ),
        );
        return response;
      },
      { preconnect: fetch.preconnect },
    ),
    signal: new AbortController().signal,
  });
  return { store, requests };
}

test("stores a picture through the authenticated listener", async () => {
  const { store, requests } = client(new Response(null, { status: 204 }));
  await store.put(picture, new Uint8Array([1, 2, 3]));
  const [request] = requests;
  expect(request?.method).toBe("PUT");
  expect(request?.url).toBe(
    "http://stats.internal:7422/api/v1/map-pictures/world-frontier",
  );
  expect(request?.headers.get("authorization")).toBe("Bearer test-token");
  expect(await request?.json()).toEqual({ ...picture, webp: "AQID" });
});

test("a refusal is final and an outage is retried", async () => {
  await expect(
    client(new Response("", { status: 400 })).store.list(),
  ).rejects.toBeInstanceOf(ApplicationFailure);
  await expect(
    client(new Response("", { status: 503 })).store.list(),
  ).rejects.not.toBeInstanceOf(ApplicationFailure);
});
