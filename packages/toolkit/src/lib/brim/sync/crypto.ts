import { createHash } from "node:crypto";
import { Decrypter, Encrypter } from "age-encryption";
import { SyncSetupError } from "./errors.ts";

/**
 * Every object `brim sync` writes is zstd-compressed and then age-encrypted
 * to one hybrid post-quantum recipient (ML-KEM-768 + X25519, `age1pq1…`), so
 * archived ciphertext stays confidential against harvest-now-decrypt-later.
 * Pushing needs only the public recipient, so a machine that only uploads
 * never holds the decryption identity.
 *
 * Objects written before the hybrid recipient existed are X25519-only. The
 * opener still accepts the legacy X25519 identity so they stay readable until
 * `brim sync reencrypt` has rewritten them.
 */

const HYBRID_RECIPIENT_PATTERN = /^age1pq1[0-9a-z]+$/;
const HYBRID_IDENTITY_PREFIX = "AGE-SECRET-KEY-PQ-1";
const LEGACY_IDENTITY_PREFIX = "AGE-SECRET-KEY-1";

/** Header stanza types age writes for each recipient kind. */
export const HYBRID_STANZA = "mlkem768x25519";

export function assertRecipient(recipient: string): string {
  if (!HYBRID_RECIPIENT_PATTERN.test(recipient)) {
    throw new SyncSetupError(
      "brim sync recipient must be an age hybrid post-quantum public key (age1pq1…); X25519 recipients are no longer accepted for new objects.",
    );
  }
  try {
    new Encrypter().addRecipient(recipient);
  } catch (error: unknown) {
    throw new SyncSetupError(
      `brim sync recipient is not a valid age hybrid public key: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return recipient;
}

export type ParsedIdentities = {
  /** `AGE-SECRET-KEY-PQ-1…` identities. */
  readonly hybrid: readonly string[];
  /** `AGE-SECRET-KEY-1…` identities, accepted only to read old objects. */
  readonly legacy: readonly string[];
};

/**
 * Parses an age identity file's text: one identity per line, blank lines and
 * `#` comments ignored. It holds the hybrid identity and, until the migration
 * finishes, the legacy X25519 one.
 */
export function parseIdentities(text: string): ParsedIdentities {
  const hybrid: string[] = [];
  const legacy: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (line.startsWith(HYBRID_IDENTITY_PREFIX)) hybrid.push(line);
    else if (line.startsWith(LEGACY_IDENTITY_PREFIX)) legacy.push(line);
    else {
      throw new SyncSetupError(
        "The brim sync identities must be age identities (AGE-SECRET-KEY-PQ-1… and, while migrating, AGE-SECRET-KEY-1…), one per line.",
      );
    }
  }
  if (hybrid.length === 0 && legacy.length === 0) {
    throw new SyncSetupError(
      "The brim sync identities must include at least one age identity.",
    );
  }
  return { hybrid, legacy };
}

export type Sealer = (plaintext: Uint8Array) => Promise<Uint8Array>;
export type Opener = (sealed: Uint8Array) => Promise<Uint8Array>;

export function createSealer(recipient: string): Sealer {
  assertRecipient(recipient);
  return async (plaintext) => {
    const encrypter = new Encrypter();
    encrypter.addRecipient(recipient);
    return encrypter.encrypt(Bun.zstdCompressSync(plaintext, { level: 6 }));
  };
}

function decrypter(identities: readonly string[]): Decrypter {
  const result = new Decrypter();
  for (const identity of identities) result.addIdentity(identity);
  return result;
}

export function createOpener(identityText: string): Opener {
  const { hybrid, legacy } = parseIdentities(identityText);
  const dec = decrypter([...hybrid, ...legacy]);
  return async (sealed) =>
    new Uint8Array(Bun.zstdDecompressSync(await dec.decrypt(sealed)));
}

/**
 * The recipient stanza types in an age file's header, in order. Reads only the
 * text header, so it never needs an identity.
 */
export function stanzaTypes(sealed: Uint8Array): string[] {
  const head = new TextDecoder("latin1").decode(
    sealed.subarray(0, Math.min(sealed.length, 8192)),
  );
  if (!head.startsWith("age-encryption.org/v1\n")) {
    throw new Error("not an age file: missing version line");
  }
  const types: string[] = [];
  for (const line of head.split("\n").slice(1)) {
    if (line.startsWith("---")) return types;
    if (line.startsWith("-> ")) types.push(line.slice(3).split(" ")[0] ?? "");
  }
  throw new Error("age header is longer than 8192 bytes or truncated");
}

/** True when every recipient stanza is the hybrid post-quantum one. */
export function isHybridOnly(sealed: Uint8Array): boolean {
  const types = stanzaTypes(sealed);
  return types.length > 0 && types.every((type) => type === HYBRID_STANZA);
}

export type Resealer = (sealed: Uint8Array) => Promise<{
  readonly sealed: Uint8Array;
  readonly plainBytes: number;
}>;

/**
 * Rewrites one age file from its current recipients to the hybrid recipient.
 * The zstd layer is untouched, so the content is byte-identical underneath.
 * It opens the old file with every identity, encrypts to `recipient`, then
 * proves the new file opens with a hybrid identity alone and yields the same
 * bytes; a failed proof throws before anything is stored.
 */
export function createResealer(
  identityText: string,
  recipient: string,
): Resealer {
  assertRecipient(recipient);
  const { hybrid, legacy } = parseIdentities(identityText);
  if (hybrid.length === 0) {
    throw new SyncSetupError(
      "brim sync reencrypt needs the hybrid identity (AGE-SECRET-KEY-PQ-1…) in BRIM_SYNC_AGE_IDENTITY to verify its output.",
    );
  }
  const reader = decrypter([...hybrid, ...legacy]);
  const verifier = decrypter(hybrid);
  return async (sealed) => {
    const inner = await reader.decrypt(sealed);
    const encrypter = new Encrypter();
    encrypter.addRecipient(recipient);
    const rewritten = await encrypter.encrypt(inner);
    if (!isHybridOnly(rewritten)) {
      throw new Error("re-encrypted object still has a non-hybrid recipient");
    }
    const roundTrip = await verifier.decrypt(rewritten);
    if (
      roundTrip.length !== inner.length ||
      sha256Hex(roundTrip) !== sha256Hex(inner)
    ) {
      throw new Error("re-encrypted object did not round-trip");
    }
    return { sealed: rewritten, plainBytes: inner.length };
  };
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}
