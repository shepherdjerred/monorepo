import path from "node:path";
import { mkdir, rename } from "node:fs/promises";
import {
  VOICE_CORPUS_MAX_BYTES,
  voiceCorpusManifestSchema,
  type VoiceCorpusFormat,
  type VoiceCorpusManifest,
} from "@shepherdjerred/streambot/voice/corpus-schema.ts";
import {
  STREAMBOT_VOICE_PHRASE_SPEC,
  voiceCorpusClipCount,
  type VoiceCorpusPhraseSpec,
} from "@shepherdjerred/streambot/voice/corpus-recipes.ts";
import { decodeDiscordOpusContainer } from "@shepherdjerred/voice-assistant/audio/discord-opus-container.ts";

export const DEFAULT_VOICE_CORPUS_DIR = path.resolve(
  import.meta.dir,
  "../../test/fixtures/voice-corpus",
);

export function sha256(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return hasher.digest("hex");
}

export async function atomicWrite(
  destination: string,
  bytes: Uint8Array | string,
): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true });
  const staging = `${destination}.tmp-${crypto.randomUUID()}`;
  await Bun.write(staging, bytes);
  await rename(staging, destination);
}

export async function loadVoiceCorpusManifest(
  corpusDir = DEFAULT_VOICE_CORPUS_DIR,
  format: VoiceCorpusFormat = "streambot-discord-opus-v1",
): Promise<VoiceCorpusManifest> {
  const file = Bun.file(path.join(corpusDir, "manifest.json"));
  if (!(await file.exists())) {
    throw new Error(
      `Voice corpus manifest is missing: ${file.name ?? "manifest.json"}`,
    );
  }
  return voiceCorpusManifestSchema(format).parse(await file.json());
}

export type VoiceCorpusVerification = {
  readonly clipCount: number;
  readonly totalBytes: number;
};

function verifyCorpusComposition(
  manifest: VoiceCorpusManifest,
  spec: VoiceCorpusPhraseSpec,
): void {
  const expectedClipCount = voiceCorpusClipCount(spec);
  if (manifest.entries.length !== expectedClipCount) {
    throw new Error(
      `Voice corpus must contain ${String(expectedClipCount)} entries, found ${String(manifest.entries.length)}`,
    );
  }
  // Composition, not just count: recall() treats an empty bucket as 100%, so a 400-entry
  // corpus with a hollowed-out category would silently weaken every acceptance number.
  const composition: Record<string, number> = {
    "clean-positive": spec.groupCounts.cleanPositive,
    "stress-positive": spec.groupCounts.stressPositive,
    "near-match-negative": spec.groupCounts.nearMatchNegative,
    "ordinary-negative": spec.groupCounts.ordinaryNegative,
    "background-negative": spec.groupCounts.backgroundNegative,
  };
  for (const [category, expected] of Object.entries(composition)) {
    const actual = manifest.entries.filter(
      (entry) => entry.category === category,
    ).length;
    if (actual !== expected) {
      throw new Error(
        `Voice corpus must contain ${String(expected)} ${category} entries, found ${String(actual)}`,
      );
    }
  }
}

async function verifyCorpusEntry(
  corpusDir: string,
  entry: VoiceCorpusManifest["entries"][number],
): Promise<number> {
  const bytes = new Uint8Array(
    await Bun.file(path.join(corpusDir, entry.file)).arrayBuffer(),
  );
  if (sha256(bytes) !== entry.sha256) {
    throw new Error(`Voice corpus checksum mismatch: ${entry.file}`);
  }
  const container = decodeDiscordOpusContainer(bytes);
  if (container.packets.length !== entry.packetCount) {
    throw new Error(`Voice corpus packet count mismatch: ${entry.file}`);
  }
  if (container.durationMs !== entry.durationMs) {
    throw new Error(`Voice corpus duration mismatch: ${entry.file}`);
  }
  return bytes.byteLength;
}

export async function verifyVoiceCorpus(
  corpusDir = DEFAULT_VOICE_CORPUS_DIR,
  requireComplete = true,
  spec: VoiceCorpusPhraseSpec = STREAMBOT_VOICE_PHRASE_SPEC,
): Promise<VoiceCorpusVerification> {
  const manifest = await loadVoiceCorpusManifest(corpusDir, spec.format);
  if (requireComplete) {
    verifyCorpusComposition(manifest, spec);
  }
  const ids = new Set<string>();
  const files = new Set<string>();
  let totalBytes = 0;
  for (const entry of manifest.entries) {
    if (ids.has(entry.id)) throw new Error(`Duplicate corpus id: ${entry.id}`);
    if (files.has(entry.file)) {
      throw new Error(`Duplicate corpus file: ${entry.file}`);
    }
    ids.add(entry.id);
    files.add(entry.file);
    totalBytes += await verifyCorpusEntry(corpusDir, entry);
  }
  if (totalBytes > VOICE_CORPUS_MAX_BYTES) {
    throw new Error(
      `Voice corpus is ${String(totalBytes)} bytes; maximum is ${String(VOICE_CORPUS_MAX_BYTES)}`,
    );
  }
  return { clipCount: manifest.entries.length, totalBytes };
}
