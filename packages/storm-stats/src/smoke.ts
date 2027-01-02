import ingestContract from "#contracts/ingest-v1.json";

/**
 * The production image holds one executable and no Bun, so it checks itself:
 * `storm-stats --smoke` starts the real listeners and probes them.
 */
const PUBLIC = "http://127.0.0.1:17420";
const ADMIN = "http://127.0.0.1:17421";
const INGEST = "http://127.0.0.1:17422";
const INGEST_TOKEN = "smoke-storm-stats-ingest-token-0000";

export const SMOKE_ENVIRONMENT = {
  HOST: "127.0.0.1",
  PORT: "17420",
  STORM_STATS_ADMIN_PORT: "17421",
  STORM_STATS_INGEST_PORT: "17422",
  STORM_STATS_INGEST_TOKEN: INGEST_TOKEN,
  STORM_STATS_DATABASE_PATH: ":memory:",
  FEATURE_FLAGS_MODE: "disabled",
} as const;

export const SMOKE_INGEST_BATCH = {
  schemaVersion: ingestContract.schemaVersion,
  batchId: "00000000-0000-4000-8000-000000000001",
  serverName: "The Storm",
  sentAt: "2026-11-22T19:00:00Z",
  events: [
    {
      type: "connection_bounce",
      eventId: "00000000-0000-4000-8000-000000000002",
      occurredAt: "2026-11-22T19:00:00Z",
      playerUuid: null,
      playerName: "SmokeProbe",
      category: "maintenance",
      reason: "smoke test",
      joinAddress: "ts-mc.net",
    },
  ],
  playerSnapshots: [],
  serverSnapshot: null,
  domainSnapshots: null,
} as const;

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`Smoke: ${url} returned ${String(response.status)}`);
  }
  return response;
}

/** Checks that a page has its root element and that its script loads. */
async function probePage(origin: string): Promise<string> {
  const pageResponse = await fetchOk(`${origin}/`);
  const html = await pageResponse.text();
  if (!/<div\b[^>]*\sid="root"(?=[\s>])[^>]*>\s*<\/div>/u.test(html)) {
    throw new Error(`Smoke: the page at ${origin} has no root element`);
  }
  const asset = /src="(?<path>\/assets\/[^"]+\.js)"/u.exec(html)?.groups?.[
    "path"
  ];
  if (asset === undefined) {
    throw new Error(`Smoke: the page at ${origin} links no script`);
  }
  await fetchOk(new URL(asset, pageResponse.url).href);
  return asset;
}

async function probePages(): Promise<void> {
  await fetchOk(`${PUBLIC}/healthz`);
  const current = await probePage(PUBLIC);
  // Staff get the redesigned site; the public doesn't while its flag is off.
  const redesigned = await probePage(ADMIN);
  if (current === redesigned) {
    throw new Error("Smoke: both listeners serve the same client");
  }
  const direct = await fetch(`${PUBLIC}/next.html`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (direct.status !== 404) {
    throw new Error(
      `Smoke: the public listener answered /next.html with ${String(direct.status)}`,
    );
  }
}

async function probeListenerIsolation(): Promise<void> {
  const viewerRes = await fetchOk(`${ADMIN}/api/v1/viewer`);
  const viewer: unknown = await viewerRes.json();
  if (
    typeof viewer !== "object" ||
    viewer === null ||
    !("role" in viewer) ||
    viewer.role !== "staff"
  ) {
    throw new Error("Smoke: admin viewer endpoint did not return staff role");
  }

  const staffOnPublic = await fetch(`${PUBLIC}/api/staff/network`, {
    signal: AbortSignal.timeout(10_000),
  });
  const contentType = staffOnPublic.headers.get("content-type") ?? "";
  if (
    staffOnPublic.status !== 404 ||
    !contentType.includes("application/json")
  ) {
    throw new Error(
      `Smoke: public listener staff route returned ${String(staffOnPublic.status)}`,
    );
  }
}

async function probeIngest(): Promise<void> {
  const ingestRes = await fetchOk(`${INGEST}/api/v1/ingest`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${INGEST_TOKEN}`,
    },
    body: JSON.stringify(SMOKE_INGEST_BATCH),
  });
  const ingestBody: unknown = await ingestRes.json();
  if (
    typeof ingestBody !== "object" ||
    ingestBody === null ||
    !("acceptedEvents" in ingestBody) ||
    ingestBody.acceptedEvents !== 1
  ) {
    throw new Error("Smoke: ingest endpoint did not accept the smoke event");
  }
}

export async function probeListeners(): Promise<void> {
  await probePages();
  await probeListenerIsolation();
  await probeIngest();
}
