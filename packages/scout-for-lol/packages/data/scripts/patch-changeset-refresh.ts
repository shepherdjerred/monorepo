import type { RiotPatch } from "./riot-patch.ts";
import type { PatchChangeset } from "#src/data-dragon/patch-notes.ts";
import { archiveThenAnalyze } from "./patch-notes-archive.ts";

export type PatchChangesetSteps = {
  fetchNotes: (patch: RiotPatch) => Promise<string>;
  analyze: (patch: RiotPatch, notes: string) => Promise<PatchChangeset>;
  save: (changeset: PatchChangeset) => Promise<void>;
  saveRaw: (patch: RiotPatch, notes: string) => Promise<void>;
};

/**
 * Ask Opus to analyze deterministically fetched patch notes (`summary` +
 * per-change data feed Scout analysis, `changelogHighlights` feed the public
 * changelog), archiving the raw notes before persisting the analysis. Any failure
 * propagates: a refresh without analysis is a failed refresh.
 */
export async function refreshPatchChangeset(
  patch: RiotPatch,
  steps: PatchChangesetSteps,
): Promise<string[]> {
  console.log(`🤖 Analyzing patch ${patch.patch} notes via Opus...`);
  const officialPatchContent = await steps.fetchNotes(patch);
  const changeset = await archiveThenAnalyze(
    patch,
    officialPatchContent,
    steps.analyze,
    steps.saveRaw,
  );
  await steps.save(changeset);
  console.log(
    `✓ Wrote patch changeset (${String(changeset.champions.length)} champion, ${String(changeset.items.length)} item, ${String(changeset.systems.length)} system changes)`,
  );
  return changeset.changelogHighlights;
}
