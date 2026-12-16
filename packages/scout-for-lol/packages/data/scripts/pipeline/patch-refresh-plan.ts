import { z } from "zod";
import type { PatchChangeLine } from "#src/data-dragon/patch-changes-schema.ts";
import type { ChampionId } from "#src/model/core/identifiers.ts";
import { getChampionByKey } from "#src/model/riot/champion-registry.ts";
import type { Lane } from "#src/model/riot/lane.ts";
import type {
  ChampionTipsFile,
  OutputTip,
} from "#src/tips/output/champion-tips.ts";

const Version = z.string().regex(/^\d{1,4}\.\d{1,4}(?:\.\d{1,4})?$/u);

function versionOrder(raw: string, calendarOffset: number): number {
  const [major = 0, minor = 0] = Version.parse(raw).split(".").map(Number);
  return (major + calendarOffset) * 10_000 + minor;
}

/** Riot's 2026 notes use 26.x for Data Dragon 16.x, and so on by season. */
export function tipNotesBetweenVersions(
  lines: readonly PatchChangeLine[],
  fromDataDragon: string,
  throughDataDragon: string,
): PatchChangeLine[] {
  const after = versionOrder(fromDataDragon, 10);
  const through = versionOrder(throughDataDragon, 10);
  return lines.filter(({ patch }) => {
    const order = versionOrder(patch, 0);
    return order > after && order <= through;
  });
}

export type PatchTipUnit = {
  lane: Lane;
  championIds: [ChampionId] | [ChampionId, ChampionId];
};

export function planPublishedTipRefresh(
  files: ReadonlyMap<string, ChampionTipsFile>,
  notes: readonly PatchChangeLine[],
): { current: number; candidates: PatchTipUnit[] } {
  const champions = new Set<number>();
  const items = new Set<string>();
  for (const { subject } of notes) {
    if (subject.kind === "champion") champions.add(subject.id);
    else items.add(String(subject.id));
  }
  const changedItem = (tips: readonly OutputTip[]): boolean =>
    tips.some(({ refs }) =>
      refs.some((ref) => ref.kind === "item" && items.has(ref.key)),
    );

  const candidates: PatchTipUnit[] = [];
  let current = 0;
  const seen = new Set<string>();
  for (const [key, file] of files) {
    const champion = getChampionByKey(key)?.id;
    if (champion === undefined)
      throw new Error(`No champion for published tips ${key}`);
    for (const set of file.general) {
      if (champions.has(champion) || changedItem(set.tips)) {
        candidates.push({ lane: set.lane, championIds: [champion] });
      } else {
        current += 1;
      }
    }
    for (const set of file.matchups) {
      const opponent = getChampionByKey(set.opponent)?.id;
      if (opponent === undefined)
        throw new Error(`No matchup opponent ${set.opponent}`);
      const pair =
        champion < opponent
          ? ([champion, opponent] as const)
          : ([opponent, champion] as const);
      const pairKey = `${set.lane}:${pair.join(":")}`;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);

      const reverse = files
        .get(set.opponent)
        ?.matchups.find(
          (other) => other.lane === set.lane && other.opponent === key,
        );
      if (reverse === undefined) continue;
      if (
        champions.has(champion) ||
        champions.has(opponent) ||
        changedItem(set.tips) ||
        changedItem(reverse.tips)
      ) {
        candidates.push({ lane: set.lane, championIds: [...pair] });
      } else {
        current += 1;
      }
    }
  }
  return { candidates, current };
}
