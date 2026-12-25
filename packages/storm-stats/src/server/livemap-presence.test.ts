import { expect, test } from "vitest";
import { createIngestApp, createPublicApp } from "./app.ts";
import { createTestSkinTextures } from "./test-harness.ts";
import {
  LiveMapPresenceCache,
  computeLiveMapIpHash,
  isCanonicalPublicIp,
} from "./livemap-presence.ts";
import { classifyMetricRoute } from "./metrics.ts";
import { StormStatsStore } from "./store.ts";

const SHARED_VECTOR_SECRET = "test-secret";
const SHARED_VECTOR_DATE = "2026-12-05";
const SHARED_VECTOR_IP = "203.0.113.42";
const SHARED_VECTOR_HEX =
  "a8695b51a63203d102f0fbd8923fb9bc668b204263076da2f7fc199c0c447870";

const TEST_TOKEN = "storm-stats-livemap-presence-test-token-001";
const ALICE_UUID = "11111111-1111-4000-8000-000000000001";
const BOB_UUID = "22222222-2222-4000-8000-000000000002";
const BEDROCK_UUID = "00000000-0000-0000-0009-01f9e3d21001";

test("isCanonicalPublicIp accepts and normalizes public IPv4/IPv6 and rejects private/reserved addresses", () => {
  expect(isCanonicalPublicIp("203.0.113.42")).toBe("203.0.113.42");
  expect(isCanonicalPublicIp(" 8.8.8.8 ")).toBe("8.8.8.8");
  expect(isCanonicalPublicIp("100.63.255.255")).toBe("100.63.255.255");
  expect(isCanonicalPublicIp("100.128.0.1")).toBe("100.128.0.1");
  expect(isCanonicalPublicIp("172.15.255.255")).toBe("172.15.255.255");
  expect(isCanonicalPublicIp("172.32.0.1")).toBe("172.32.0.1");

  // IPv6 canonicalization (RFC 5952) and IPv4-mapped IPv6 unwrapping
  expect(isCanonicalPublicIp("2606:4700:4700:0000:0000:0000:0000:1111")).toBe(
    "2606:4700:4700::1111",
  );
  expect(isCanonicalPublicIp("2001:0DB8:0:0:0:0:0:0001")).toBe("2001:db8::1");
  expect(isCanonicalPublicIp("2001:db8:0:1:1:1:1:1")).toBe(
    "2001:db8:0:1:1:1:1:1",
  );
  expect(isCanonicalPublicIp("::ffff:203.0.113.42")).toBe("203.0.113.42");
  expect(isCanonicalPublicIp("::FFFF:cb00:712a")).toBe("203.0.113.42");

  // Rejected non-public IPv4
  const rejected = [
    "",
    "   ",
    "example.com",
    "203.0.113.42:25565",
    "203.0.113.042",
    "256.0.0.1",
    "0.0.0.0",
    "0.12.34.56",
    "10.0.0.1",
    "100.64.0.1",
    "100.96.247.28",
    "100.127.255.254",
    "127.0.0.1",
    "127.1.2.3",
    "169.254.1.1",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.1",
    "224.0.0.1",
    "239.255.255.255",
    // Rejected non-public IPv6 & IPv4-mapped private IPv6
    "::",
    "::1",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.5",
    "::ffff:100.64.0.1",
    "::ffff:192.168.0.1",
    "2001:db8::1::2",
  ];
  for (const candidate of rejected) {
    expect(
      isCanonicalPublicIp(candidate),
      `expected reject: ${candidate}`,
    ).toBeNull();
  }
});

test("computeLiveMapIpHash matches the cross-language Java/TypeScript HMAC-SHA256 vector", () => {
  const hash = computeLiveMapIpHash(
    SHARED_VECTOR_SECRET,
    SHARED_VECTOR_IP,
    SHARED_VECTOR_DATE,
  );
  expect(hash).toBe(SHARED_VECTOR_HEX);
  expect(hash).toMatch(/^[0-9a-f]{64}$/u);
  expect(
    computeLiveMapIpHash(SHARED_VECTOR_SECRET, SHARED_VECTOR_IP, "2026-12-06"),
  ).not.toBe(SHARED_VECTOR_HEX);
  expect(
    computeLiveMapIpHash("other-secret", SHARED_VECTOR_IP, SHARED_VECTOR_DATE),
  ).not.toBe(SHARED_VECTOR_HEX);
});

test("LiveMapPresenceCache supports single/household matches, deduplication, UTC midnight rollover, and TTL expiration", () => {
  const cache = new LiveMapPresenceCache(120_000);
  const justBeforeMidnight = new Date("2026-12-05T23:59:30Z");
  const hashDec05 = computeLiveMapIpHash(
    SHARED_VECTOR_SECRET,
    SHARED_VECTOR_IP,
    "2026-12-05",
  );
  const otherHash = computeLiveMapIpHash(
    SHARED_VECTOR_SECRET,
    "198.51.100.7",
    "2026-12-05",
  );

  cache.replace(
    [
      { uuid: ALICE_UUID, name: "Alice", ipHash: hashDec05 },
      { uuid: BOB_UUID, name: "Bob", ipHash: hashDec05 },
      { uuid: ALICE_UUID, name: "Alice", ipHash: hashDec05 },
      { uuid: BEDROCK_UUID, name: ".BedrockPlayer", ipHash: otherHash },
    ],
    justBeforeMidnight.getTime(),
  );

  // Same UTC day: 2 household players, duplicate UUID deduplicated
  expect(
    cache.matchIp(
      SHARED_VECTOR_SECRET,
      SHARED_VECTOR_IP,
      new Date("2026-12-05T23:59:50Z"),
    ),
  ).toEqual([
    { uuid: ALICE_UUID, name: "Alice" },
    { uuid: BOB_UUID, name: "Bob" },
  ]);

  // Single match on another public IP
  expect(
    cache.matchIp(
      SHARED_VECTOR_SECRET,
      "198.51.100.7",
      new Date("2026-12-05T23:59:50Z"),
    ),
  ).toEqual([{ uuid: BEDROCK_UUID, name: ".BedrockPlayer" }]);

  // UTC midnight rollover: 45s into 2026-12-06 still matches 2026-12-05 hash!
  expect(
    cache.matchIp(
      SHARED_VECTOR_SECRET,
      `::ffff:${SHARED_VECTOR_IP}`,
      new Date("2026-12-06T00:00:15Z"),
    ),
  ).toEqual([
    { uuid: ALICE_UUID, name: "Alice" },
    { uuid: BOB_UUID, name: "Bob" },
  ]);

  // Exactly at TTL boundary (120_000 ms later): still valid
  expect(
    cache.matchIp(
      SHARED_VECTOR_SECRET,
      SHARED_VECTOR_IP,
      new Date(justBeforeMidnight.getTime() + 120_000),
    ),
  ).toHaveLength(2);

  // Past TTL boundary (120_001 ms later): expired -> empty
  expect(
    cache.matchIp(
      SHARED_VECTOR_SECRET,
      SHARED_VECTOR_IP,
      new Date(justBeforeMidnight.getTime() + 120_001),
    ),
  ).toEqual([]);

  // Empty secret or private IP always returns empty
  expect(cache.matchIp("", SHARED_VECTOR_IP, justBeforeMidnight)).toEqual([]);
  expect(
    cache.matchIp(SHARED_VECTOR_SECRET, "10.0.0.1", justBeforeMidnight),
  ).toEqual([]);
});

test("Hono ingest PUT /api/v1/livemap-presence and public /api/v1/livemap/locate-me enforce auth, CORS, and CF-Connecting-IP", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    let now = new Date("2026-12-05T18:00:00Z");
    let ingestEnabled = true;
    const liveMapPresence = new LiveMapPresenceCache(120_000);

    const ingestApp = createIngestApp({
      store,
      ingestToken: TEST_TOKEN,
      ingestEnabled: async () => ingestEnabled,
      staffRetentionMode: async () => "report",
      maxBodyBytes: 4096,
      liveMapPresence,
      now: () => now,
    });
    const publicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      liveMapPresence,
      liveMapHmacSecret: TEST_TOKEN,
      allowDevCors: false,
      now: () => now,
    });

    const hash = computeLiveMapIpHash(
      TEST_TOKEN,
      SHARED_VECTOR_IP,
      "2026-12-05",
    );
    const payload = {
      players: [
        { uuid: ALICE_UUID, name: "Alice", ipHash: hash },
        { uuid: BEDROCK_UUID, name: ".BedrockUser", ipHash: hash },
      ],
    };

    const putPresence = (body: string, token: string | null = TEST_TOKEN) =>
      ingestApp.request("/api/v1/livemap-presence", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        },
        body,
      });

    // Auth & gate checks
    const noTokenRes = await putPresence(JSON.stringify(payload), null);
    expect(noTokenRes.status).toBe(401);
    const wrongTokenRes = await putPresence(JSON.stringify(payload), "wrong");
    expect(wrongTokenRes.status).toBe(401);

    ingestEnabled = false;
    const disabledRes = await putPresence(JSON.stringify(payload));
    expect(disabledRes.status).toBe(503);
    ingestEnabled = true;

    const tooLargeRes = await putPresence(
      JSON.stringify({ pad: "x".repeat(5000) }),
    );
    expect(tooLargeRes.status).toBe(413);
    const badJsonRes = await putPresence("{bad-json");
    expect(badJsonRes.status).toBe(400);
    const badSchemaRes = await putPresence(
      JSON.stringify({
        players: [{ uuid: ALICE_UUID, name: "Alice", ipHash: "short" }],
      }),
    );
    expect(badSchemaRes.status).toBe(400);

    // Valid PUT
    const okPut = await putPresence(JSON.stringify(payload));
    expect(okPut.status).toBe(200);
    expect(await okPut.json()).toEqual({ ok: true, count: 2 });

    // CORS preflight: allowed prod origin
    for (const origin of ["https://livemap.ts-mc.net"]) {
      const preflight = await publicApp.request("/api/v1/livemap/locate-me", {
        method: "OPTIONS",
        headers: { origin, host: "stats.ts-mc.net" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
      expect(preflight.headers.get("vary")).toBe("Origin");
      expect(preflight.headers.get("cache-control")).toBe("no-store");
    }

    // CORS preflight: disallowed origins rejected
    for (const badOrigin of [
      "https://evil.example",
      "https://bluemap.ts-mc.net",
      "https://livemap.ts-mc.net.evil.example",
      "http://localhost:5173",
    ]) {
      const preflight = await publicApp.request("/api/v1/livemap/locate-me", {
        method: "OPTIONS",
        headers: { origin: badOrigin, host: "stats.ts-mc.net" },
      });
      expect(preflight.status).toBe(403);
      expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    }

    // Localhost Host permits localhost dev origin
    const localPreflight = await publicApp.request(
      "/api/v1/livemap/locate-me",
      {
        method: "OPTIONS",
        headers: {
          origin: "http://localhost:5173",
          host: "localhost:7420",
        },
      },
    );
    expect(localPreflight.status).toBe(204);
    expect(localPreflight.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173",
    );

    // GET locate-me with CF-Connecting-IP returns both household matches
    const locateRes = await publicApp.request("/api/v1/livemap/locate-me", {
      headers: {
        origin: "https://livemap.ts-mc.net",
        host: "stats.ts-mc.net",
        "cf-connecting-ip": SHARED_VECTOR_IP,
      },
    });
    expect(locateRes.status).toBe(200);
    expect(locateRes.headers.get("access-control-allow-origin")).toBe(
      "https://livemap.ts-mc.net",
    );
    expect(locateRes.headers.get("vary")).toBe("Origin");
    expect(locateRes.headers.get("cache-control")).toBe("no-store");
    expect(await locateRes.json()).toEqual({
      matches: [
        { uuid: ALICE_UUID, name: "Alice" },
        { uuid: BEDROCK_UUID, name: ".BedrockUser" },
      ],
    });

    // Disallowed origin omits ACAO header
    const badOriginGet = await publicApp.request("/api/v1/livemap/locate-me", {
      headers: {
        origin: "https://evil.example",
        host: "stats.ts-mc.net",
        "cf-connecting-ip": SHARED_VECTOR_IP,
      },
    });
    expect(badOriginGet.status).toBe(200);
    expect(badOriginGet.headers.get("access-control-allow-origin")).toBeNull();

    // X-Forwarded-For is NEVER trusted
    const xffOnlyRes = await publicApp.request("/api/v1/livemap/locate-me", {
      headers: {
        origin: "https://livemap.ts-mc.net",
        "x-forwarded-for": SHARED_VECTOR_IP,
      },
    });
    expect(xffOnlyRes.status).toBe(200);
    expect(await xffOnlyRes.json()).toEqual({ matches: [] });

    // Private CF-Connecting-IP returns empty
    const privateRes = await publicApp.request("/api/v1/livemap/locate-me", {
      headers: { "cf-connecting-ip": "100.96.247.28" },
    });
    expect(privateRes.status).toBe(200);
    expect(await privateRes.json()).toEqual({ matches: [] });

    // TTL expiry returns empty
    now = new Date("2026-12-05T18:02:01Z");
    const expiredRes = await publicApp.request("/api/v1/livemap/locate-me", {
      headers: { "cf-connecting-ip": SHARED_VECTOR_IP },
    });
    expect(expiredRes.status).toBe(200);
    expect(await expiredRes.json()).toEqual({ matches: [] });

    // Public app without liveMapPresence configured returns empty cleanly
    const unconfiguredPublicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
    });
    const unconfiguredRes = await unconfiguredPublicApp.request(
      "/api/v1/livemap/locate-me",
      {
        headers: { "cf-connecting-ip": SHARED_VECTOR_IP },
      },
    );
    expect(unconfiguredRes.status).toBe(200);
    expect(await unconfiguredRes.json()).toEqual({ matches: [] });

    // Metric route labels stay low-cardinality
    expect(classifyMetricRoute("/api/v1/livemap/locate-me")).toBe(
      "/api/v1/livemap/locate-me",
    );
    expect(classifyMetricRoute("/api/v1/livemap-presence")).toBe(
      "/api/v1/livemap-presence",
    );
  } finally {
    store.close();
  }
});
