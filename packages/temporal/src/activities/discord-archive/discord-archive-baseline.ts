import { CurrentMessageSchema } from "#shared/discord-archive/discord-archive-schemas.ts";
import { loadStateManifest } from "./discord-archive-io.ts";
import type { CorpusStore } from "./discord-archive-store.ts";
import { readVerifiedObject } from "./discord-archive-storage.ts";

export async function readBaselineProjection(input: {
  store: CorpusStore;
  manifestKey: string;
  guildId: string;
  channelId: string;
}) {
  const baseline = await loadStateManifest(input.store, input.manifestKey);
  if (
    baseline.guildId !== input.guildId ||
    baseline.channelId !== input.channelId
  ) {
    throw new Error(`baseline state identity mismatch for ${input.channelId}`);
  }
  const bytes = await readVerifiedObject({
    store: input.store,
    key: baseline.projectionObjectKey,
    expectedSha256: baseline.projectionSha256,
  });
  const messages = new TextDecoder()
    .decode(bytes)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => CurrentMessageSchema.parse(JSON.parse(line)));
  return { baseline, messages };
}
