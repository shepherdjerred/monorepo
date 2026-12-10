import { SkinTextureHashSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";

/** Mojang serves skins from here; the texture id is the hash we store. */
export const MOJANG_TEXTURE_BASE_URL = "https://textures.minecraft.net/texture";
export const MAX_SKIN_PNG_BYTES = 64 * 1024;
export const SKIN_FETCH_TIMEOUT_MS = 5000;
export const SKIN_NEGATIVE_CACHE_MS = 10 * 60 * 1000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const IHDR_WIDTH_OFFSET = 16;
const IHDR_HEIGHT_OFFSET = 20;
const IHDR_END_OFFSET = 24;

/** What the upstream port reports; validation happens in the service. */
export type SkinTexturePortResult =
  | { readonly kind: "ok"; readonly bytes: Uint8Array }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed"; readonly reason: string };

/** The only thing the service knows about where skins come from. */
export type SkinTexturePort = {
  readonly fetchTexture: (hash: string) => Promise<SkinTexturePortResult>;
};

/** Persistence the service needs; implemented by the SQLite store. */
export type SkinTextureStorage = {
  readonly getSkinTexture: (hash: string) => Uint8Array | null;
  readonly putSkinTexture: (
    hash: string,
    png: Uint8Array,
    fetchedAtIso: string,
  ) => void;
  /** True when some player row reports this hash (the route is not an open proxy). */
  readonly isSkinHashReferenced: (hash: string) => boolean;
};

export type SkinTextureOutcome =
  | { readonly kind: "png"; readonly bytes: Uint8Array }
  | { readonly kind: "not_found" }
  | { readonly kind: "unavailable" };

/**
 * Minecraft skins are 64x64 (modern) or 64x32 (legacy). Returns null when the
 * bytes are not a PNG of one of those sizes. Only the IHDR chunk is read: a
 * head needs nothing decoded, and the browser rejects a corrupt body itself.
 */
export function validateSkinPng(bytes: Uint8Array): string | null {
  if (bytes.length > MAX_SKIN_PNG_BYTES) {
    return "texture exceeds the size cap";
  }
  if (bytes.length < IHDR_END_OFFSET) {
    return "texture is truncated";
  }
  if (PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) {
    return "texture is not a PNG";
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isIhdr = view.getUint32(12) === 0x49_48_44_52;
  if (!isIhdr) {
    return "PNG does not start with IHDR";
  }
  const width = view.getUint32(IHDR_WIDTH_OFFSET);
  const height = view.getUint32(IHDR_HEIGHT_OFFSET);
  if (width !== 64 || (height !== 64 && height !== 32)) {
    return `texture is ${String(width)}x${String(height)}, not 64x64 or 64x32`;
  }
  return null;
}

async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes || response.body === null) {
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Fetches from textures.minecraft.net with a timeout and a hard size cap. */
/** The slice of `fetch` the port uses, so tests can stand in for the network. */
export type TextureFetch = (
  url: string,
  init: { readonly signal: AbortSignal; readonly redirect: "error" },
) => Promise<Response>;

export function createMojangSkinTexturePort(
  fetchImpl: TextureFetch = (url, init) => fetch(url, init),
  options: { readonly timeoutMs?: number; readonly maxBytes?: number } = {},
): SkinTexturePort {
  const timeoutMs = options.timeoutMs ?? SKIN_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_SKIN_PNG_BYTES;
  return {
    async fetchTexture(hash) {
      try {
        const response = await fetchImpl(`${MOJANG_TEXTURE_BASE_URL}/${hash}`, {
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
        if (response.status === 404) {
          return { kind: "not_found" };
        }
        if (!response.ok) {
          return {
            kind: "failed",
            reason: `upstream status ${String(response.status)}`,
          };
        }
        const bytes = await readCapped(response, maxBytes);
        return bytes === null
          ? { kind: "failed", reason: "texture exceeds the size cap" }
          : { kind: "ok", bytes };
      } catch (error) {
        return {
          kind: "failed",
          reason: error instanceof Error ? error.message : "fetch failed",
        };
      }
    },
  };
}

type NegativeEntry = {
  readonly until: number;
  readonly outcome: "not_found" | "unavailable";
};

/**
 * Serves skin PNGs from SQLite, fetching each hash from the port at most once
 * at a time (single flight) and remembering failures in memory for a while so
 * a bad hash cannot hammer Mojang. Hashes no player reports are never fetched.
 */
export class SkinTextureService {
  readonly #storage: SkinTextureStorage;
  readonly #port: SkinTexturePort;
  readonly #now: () => Date;
  readonly #negativeTtlMs: number;
  readonly #inflight = new Map<string, Promise<SkinTextureOutcome>>();
  readonly #negative = new Map<string, NegativeEntry>();

  constructor(options: {
    readonly storage: SkinTextureStorage;
    readonly port: SkinTexturePort;
    readonly now?: () => Date;
    readonly negativeTtlMs?: number;
  }) {
    this.#storage = options.storage;
    this.#port = options.port;
    this.#now = options.now ?? (() => new Date());
    this.#negativeTtlMs = options.negativeTtlMs ?? SKIN_NEGATIVE_CACHE_MS;
  }

  async get(hash: string): Promise<SkinTextureOutcome> {
    if (!SkinTextureHashSchema.safeParse(hash).success) {
      throw new Error(`invalid skin texture hash: ${hash}`);
    }
    const stored = this.#storage.getSkinTexture(hash);
    if (stored !== null) {
      return { kind: "png", bytes: stored };
    }
    const negative = this.#negative.get(hash);
    if (negative !== undefined) {
      if (negative.until > this.#now().getTime()) {
        return { kind: negative.outcome };
      }
      this.#negative.delete(hash);
    }
    if (!this.#storage.isSkinHashReferenced(hash)) {
      return { kind: "not_found" };
    }
    const existing = this.#inflight.get(hash);
    if (existing !== undefined) {
      return existing;
    }
    const flight = this.#fetchOnce(hash);
    this.#inflight.set(hash, flight);
    return flight;
  }

  async #fetchOnce(hash: string): Promise<SkinTextureOutcome> {
    try {
      return await this.#fetchAndStore(hash);
    } finally {
      this.#inflight.delete(hash);
    }
  }

  async #fetchAndStore(hash: string): Promise<SkinTextureOutcome> {
    const result = await this.#port.fetchTexture(hash);
    if (result.kind === "not_found") {
      return this.#remember(hash, "not_found");
    }
    if (result.kind === "failed") {
      this.#logRejected(hash, result.reason);
      return this.#remember(hash, "unavailable");
    }
    const problem = validateSkinPng(result.bytes);
    if (problem !== null) {
      this.#logRejected(hash, problem);
      return this.#remember(hash, "unavailable");
    }
    this.#storage.putSkinTexture(hash, result.bytes, this.#now().toISOString());
    return { kind: "png", bytes: result.bytes };
  }

  #remember(
    hash: string,
    outcome: NegativeEntry["outcome"],
  ): SkinTextureOutcome {
    this.#negative.set(hash, {
      until: this.#now().getTime() + this.#negativeTtlMs,
      outcome,
    });
    return { kind: outcome };
  }

  #logRejected(hash: string, reason: string): void {
    console.warn(
      JSON.stringify({
        message: "storm_stats_skin_texture_rejected",
        service: "storm-stats",
        hash,
        reason,
      }),
    );
  }
}
