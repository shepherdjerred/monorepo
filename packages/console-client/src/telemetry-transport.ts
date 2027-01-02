const MAX_EVENTS_PER_BATCH = 50;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_NAME_LENGTH = 128;
const CLIENT_ID_STORAGE_KEY = "console-telemetry-client-id";
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const textEncoder = new TextEncoder();

export function generateUuidV4(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return "00000000-0000-4000-8000-000000000000";
  }
}

export function loadOrCreateClientId(): string {
  try {
    const existing = globalThis.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing !== null && UUID_V4_RE.test(existing)) return existing;
  } catch {
    // Storage may be unavailable or blocked; fall back to an in-memory ID.
  }
  const created = generateUuidV4();
  try {
    globalThis.localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
  } catch {
    // Best-effort persistence only.
  }
  return created;
}

export function defaultMonotonicNow(): number {
  try {
    if (
      typeof performance !== "undefined" &&
      typeof performance.now === "function"
    ) {
      return performance.now();
    }
  } catch {
    // Ignore and fall back to Date.now().
  }
  return Date.now();
}

async function sendKeepaliveFetch(
  endpoint: string,
  body: string,
): Promise<void> {
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body,
      keepalive: true,
      mode: "cors",
      credentials: "omit",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Telemetry must never throw or block the UI.
  }
}

export function defaultSend(endpoint: string, body: string): void {
  try {
    if (
      typeof navigator !== "undefined" &&
      typeof navigator.sendBeacon === "function" &&
      navigator.sendBeacon(endpoint, body)
    ) {
      return;
    }
  } catch {
    // Fall back to keepalive fetch.
  }
  if (typeof fetch === "function") void sendKeepaliveFetch(endpoint, body);
}

export function clampName(value: string): string {
  const trimmed = value.trim();
  return trimmed.length === 0 ? "unknown" : trimmed.slice(0, MAX_NAME_LENGTH);
}

export function takeNextBatch(
  clientId: string,
  events: readonly unknown[],
  startIndex: number,
): { readonly body: string | undefined; readonly nextIndex: number } {
  const batch: unknown[] = [];
  let cursor = startIndex;
  while (cursor < events.length && batch.length < MAX_EVENTS_PER_BATCH) {
    const candidate = events[cursor];
    if (candidate === undefined) break;
    const candidateBody = JSON.stringify({
      clientId,
      events: [...batch, candidate],
    });
    if (textEncoder.encode(candidateBody).byteLength > MAX_BODY_BYTES) {
      if (batch.length === 0) cursor += 1;
      break;
    }
    batch.push(candidate);
    cursor += 1;
  }
  return {
    body:
      batch.length > 0
        ? JSON.stringify({ clientId, events: batch })
        : undefined,
    nextIndex: cursor,
  };
}

export { MAX_EVENTS_PER_BATCH };
