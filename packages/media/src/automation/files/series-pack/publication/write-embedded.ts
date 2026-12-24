import {
  embeddedSubtitleFields,
  embeddedProbeEvidence,
} from "#automation/files/subtitle-lifecycle/embedded-data.ts";
import nodePath from "node:path";
import type { Transaction, FilePlanEntry } from "#automation/files/types.ts";
import { FileGuardError } from "#automation/files/types.ts";
import type { PublicationContext } from "#automation/publication-proof/invocation.ts";
import { planEmbeddedStreamFacts } from "#automation/files/subtitle-lifecycle/embedded-facts.ts";
import { publicationSubtitleSnapshot } from "#infrastructure/publication-proof/snapshots.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

/** New IDs use CREATE, never an empty upsert which could acknowledge a foreign pre-existing row. */
export async function writeSeriesPackEmbeddedV1(
  tx: Transaction,
  context: PublicationContext,
  entry: FilePlanEntry,
) {
  const facts = planEmbeddedStreamFacts(entry);
  const acknowledgements = [];
  for (const subtitle of entry.embeddedSubtitles) {
    const observed = facts?.streams.find(
      (row) => row.subtitleId === subtitle.id,
    );
    const prepared = context.preparedEmbedded?.get(subtitle.id);
    const path = nodePath.join(
      context.roots[entry.libraryKind].control,
      subtitle.relativePath,
    );
    if (
      prepared?.path !== path ||
      prepared.checksum !== subtitle.checksum ||
      context.contentProof === undefined ||
      (await context.contentProof.digest(path)) !== subtitle.checksum
    )
      throw new FileGuardError("embedded_content_changed");
    const row = await tx.subtitleAsset.create({
      data: {
        ...embeddedSubtitleFields({
          entry,
          subtitle,
          bytes: prepared.bytes,
          observed,
        }),
        matchingEvidence: {
          ...embeddedProbeEvidence(facts, observed),
          assetVersion: 0,
          assetChecksum: entry.checksum,
          exactMediaMatch: true,
          videoVersionMatch: true,
          ...legacyRecoveryEpoch,
          generations: entry.generations,
        },
      },
    });
    acknowledgements.push(publicationSubtitleSnapshot(row));
  }
  return acknowledgements;
}
