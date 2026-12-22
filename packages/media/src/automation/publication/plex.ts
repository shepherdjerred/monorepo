import { z } from "zod";
import type { PlexItem } from "#integrations/plex.ts";
import type { MediaAutomationContext } from "#automation/context.ts";

export async function publicationSections(
  context: MediaAutomationContext,
  kind: "movie" | "episode",
  signal?: AbortSignal,
) {
  const allSections = await context.plex.sections(signal);
  const permitted = await context.plexAccess(
    kind === "movie" ? "movie" : "show",
  );
  return allSections.filter(
    (section) =>
      section.type === (kind === "movie" ? "movie" : "show") &&
      section.key === permitted.sectionId,
  );
}

const ScanCheckpointSchema = z.object({
  plexScan: z
    .object({
      sectionId: z.string(),
      scope: z.string().optional(),
      offset: z.number().int().nonnegative(),
      matches: z.array(z.object({ path: z.string(), ratingKey: z.string() })),
    })
    .optional(),
});

/** Existing bounded publication scan checkpoint; stored wire shape remains unchanged. */
export async function findPublished(
  context: MediaAutomationContext,
  input: {
    sectionId: string;
    kind: "movie" | "episode";
    paths: ReadonlySet<string>;
    operationId: string;
    scope: string;
    signal?: AbortSignal | undefined;
  },
): Promise<Map<string, PlexItem[]>> {
  const { sectionId, kind, paths, operationId } = input;
  const found = new Map<string, PlexItem[]>();
  const operation = await context.db.operation.findUniqueOrThrow({
    where: { id: operationId },
  });
  const stored = ScanCheckpointSchema.parse(operation.result ?? {}).plexScan;
  const checkpoint = stored?.scope === input.scope ? stored : undefined;
  let offset = checkpoint?.sectionId === sectionId ? checkpoint.offset : 0;
  for (const match of checkpoint?.matches ?? [])
    collectPaths(
      found,
      await context.plex.metadata(match.ratingKey, input.signal),
      paths,
    );
  for (let page = 0; page < 20; page++) {
    const result = await context.plex.libraryPage(
      {
        sectionId,
        kind,
        offset,
        limit: 200,
      },
      input.signal,
    );
    for (const item of result.items) collectPaths(found, item, paths);
    offset += result.items.length;
    if (offset >= result.total) {
      offset = 0;
      break;
    }
  }
  const matches = [...found].flatMap(([path, items]) =>
    items.map((item) => ({ path, ratingKey: item.ratingKey })),
  );
  await context.db
    .$executeRaw`UPDATE "Operation" SET result = COALESCE(result, '{}'::jsonb) || ${JSON.stringify({ plexScan: { sectionId, scope: input.scope, offset, matches } })}::jsonb, "updatedAt" = NOW() WHERE id = ${operationId}`;
  return found;
}

function collectPaths(
  found: Map<string, PlexItem[]>,
  item: PlexItem,
  paths: ReadonlySet<string>,
): void {
  for (const part of item.Media?.flatMap((media) => media.Part) ?? []) {
    if (!paths.has(part.file)) continue;
    const items = found.get(part.file) ?? [];
    if (!items.some((existing) => existing.ratingKey === item.ratingKey))
      items.push(item);
    found.set(part.file, items);
  }
}
