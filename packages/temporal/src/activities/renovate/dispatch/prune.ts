import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type {
  DispatchRecord,
  Publication,
} from "#activities/renovate/store.ts";

const RETAIN_MS = 30 * 24 * 60 * 60 * 1000;

function isActivePublication(publication: Publication): boolean {
  return publication.state !== "closed" && publication.state !== "merged";
}

export function pruneDispatch(
  record: DispatchRecord,
  snapshot: RenovateRankingSnapshot,
  now: number,
): void {
  const retained = new Set(snapshot.candidates.map(({ id }) => id));
  record.value.publications = Object.fromEntries(
    Object.entries(record.value.publications).filter(
      ([, publication]) =>
        isActivePublication(publication) ||
        publication.candidates.some(
          ({ id }) =>
            retained.has(id) ||
            Date.parse(
              record.value.dispositions[id]?.updatedAt ?? publication.plannedAt,
            ) >=
              now - RETAIN_MS,
        ),
    ),
  );
  for (const publication of Object.values(record.value.publications)) {
    for (const { id } of publication.candidates) retained.add(id);
  }
  record.value.dispositions = Object.fromEntries(
    Object.entries(record.value.dispositions).filter(([id]) =>
      retained.has(id),
    ),
  );
  if (record.value.failures !== undefined)
    record.value.failures = Object.fromEntries(
      Object.entries(record.value.failures).filter(([id]) => retained.has(id)),
    );
}
