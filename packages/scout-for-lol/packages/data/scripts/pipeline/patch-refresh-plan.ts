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

export const PatchRefreshProgressSchema = z.record(
  z.string().min(1),
  z.strictObject({ patch: Version, inputHash: z.hash("sha256") }),
);
export type PatchRefreshProgress = z.infer<typeof PatchRefreshProgressSchema>;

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
  key: string;
  lane: Lane;
  championIds: [ChampionId] | [ChampionId, ChampionId];
};

function collectChanges(notes: readonly PatchChangeLine[]) {
  const champions = new Set<number>();
  const items = new Set<string>();
  for (const { subject } of notes) {
    if (subject.kind === "champion") champions.add(subject.id);
    else items.add(String(subject.id));
  }
  return { champions, items };
}

type PatchRefreshPlanInput = {
  files: ReadonlyMap<string, ChampionTipsFile>;
  notes: readonly PatchChangeLine[];
  fromDataDragon: string;
  throughDataDragon: string;
  progress: PatchRefreshProgress;
};

type ConsiderUnit = (
  unit: PatchTipUnit,
  ...sets: { inputHash: string; tips: readonly OutputTip[] }[]
) => void;

function collectChampionRefreshUnits(
  key: string,
  file: ChampionTipsFile,
  files: ReadonlyMap<string, ChampionTipsFile>,
  state: { seen: Set<string>; consider: ConsiderUnit },
): void {
  const champion = getChampionByKey(key)?.id;
  if (champion === undefined)
    throw new Error(`No champion for published tips ${key}`);
  for (const set of file.general) {
    state.consider(
      {
        key: [set.lane, champion].join(":"),
        lane: set.lane,
        championIds: [champion],
      },
      set,
    );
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
    if (state.seen.has(pairKey)) continue;
    state.seen.add(pairKey);

    const reverse = files
      .get(set.opponent)
      ?.matchups.find(
        (other) => other.lane === set.lane && other.opponent === key,
      );
    if (reverse === undefined) continue;
    state.consider(
      { key: pairKey, lane: set.lane, championIds: [...pair] },
      set,
      reverse,
    );
  }
}

export function planPublishedTipRefresh({
  files,
  notes,
  fromDataDragon,
  throughDataDragon,
  progress,
}: PatchRefreshPlanInput): { current: number; candidates: PatchTipUnit[] } {
  const changesByPatch = new Map<string, ReturnType<typeof collectChanges>>();
  const queued: { unit: PatchTipUnit; fromPatch: number }[] = [];
  const baseline = versionOrder(fromDataDragon, 10);
  let current = 0;
  const seen = new Set<string>();

  const consider: ConsiderUnit = (unit, ...sets) => {
    const completed = progress[unit.key];
    const fromPatch =
      completed !== undefined &&
      versionOrder(completed.patch, 10) > baseline &&
      sets.every((set) => set.inputHash === completed.inputHash)
        ? completed.patch
        : fromDataDragon;
    let changes = changesByPatch.get(fromPatch);
    if (changes === undefined) {
      changes = collectChanges(
        tipNotesBetweenVersions(notes, fromPatch, throughDataDragon),
      );
      changesByPatch.set(fromPatch, changes);
    }
    const { champions, items } = changes;
    const hasChangedItem = (tip: OutputTip): boolean =>
      tip.refs.some((ref) => ref.kind === "item" && items.has(ref.key));
    if (
      unit.championIds.some((id) => champions.has(id)) ||
      sets.some((set) => set.tips.some(hasChangedItem))
    ) {
      queued.push({ unit, fromPatch: versionOrder(fromPatch, 10) });
    } else {
      current += 1;
    }
  };

  for (const [key, file] of files) {
    collectChampionRefreshUnits(key, file, files, { seen, consider });
  }
  return {
    candidates: queued
      .toSorted((left, right) => left.fromPatch - right.fromPatch)
      .map(({ unit }) => unit),
    current,
  };
}
