import type { PrismaClient } from "#generated/prisma/client.ts";
import type { NewEvent } from "#domain/model.ts";
import {
  INCIDENT_INCLUDE,
  toEvent,
  toIncidentRecord,
} from "#infrastructure/prisma-mapping.ts";
import type {
  IncidentMentionCandidate,
  IncidentMentionQuery,
} from "#infrastructure/repository.ts";

/**
 * Two-stage read-time candidate lookup in PostgreSQL: uses the
 * `incident_links(kind, ref)` index for explicit links plus bounded
 * case-insensitive scans over incident text and event bodies.
 */
export async function findMentionCandidatesInPrisma(
  prisma: PrismaClient,
  query: IncidentMentionQuery,
): Promise<IncidentMentionCandidate[]> {
  const tokenFilters = query.tokens.flatMap((token) => [
    { title: { contains: token, mode: "insensitive" as const } },
    { summary: { contains: token, mode: "insensitive" as const } },
    { impact: { contains: token, mode: "insensitive" as const } },
    { exitCondition: { contains: token, mode: "insensitive" as const } },
    { resolutionNote: { contains: token, mode: "insensitive" as const } },
  ]);
  const eventFilters = query.tokens.map((token) => ({
    body: { contains: token, mode: "insensitive" as const },
  }));
  const urlLinkFilters = query.tokens.flatMap((token) => [
    { ref: { contains: token, mode: "insensitive" as const } },
    { url: { contains: token, mode: "insensitive" as const } },
  ]);

  const [indexedLinks, fallbackLinks, textIncidents, matchingEvents] =
    await Promise.all([
      query.linkKinds.length > 0 && query.linkRefs.length > 0
        ? prisma.incidentLink.findMany({
            where: {
              kind: { in: [...query.linkKinds] },
              ref: { in: [...query.linkRefs] },
            },
            select: { incidentId: true },
            take: query.limit,
          })
        : Promise.resolve([]),
      urlLinkFilters.length > 0
        ? prisma.incidentLink.findMany({
            where: { OR: urlLinkFilters },
            select: { incidentId: true },
            take: query.limit,
          })
        : Promise.resolve([]),
      tokenFilters.length > 0
        ? prisma.incident.findMany({
            where: { OR: tokenFilters },
            select: { id: true },
            orderBy: { updatedAt: "desc" },
            take: query.limit,
          })
        : Promise.resolve([]),
      eventFilters.length > 0
        ? prisma.incidentEvent.findMany({
            where: { OR: eventFilters },
            select: { incidentId: true },
            orderBy: { createdAt: "desc" },
            take: query.limit,
          })
        : Promise.resolve([]),
    ]);

  const candidateIds = [
    ...new Set([
      ...indexedLinks.map((row) => row.incidentId),
      ...fallbackLinks.map((row) => row.incidentId),
      ...textIncidents.map((row) => row.id),
      ...matchingEvents.map((row) => row.incidentId),
    ]),
  ];
  if (candidateIds.length === 0) return [];

  const [rows, events] = await Promise.all([
    prisma.incident.findMany({
      where: { id: { in: candidateIds } },
      include: INCIDENT_INCLUDE,
      orderBy: { updatedAt: "desc" },
      take: query.limit,
    }),
    prisma.incidentEvent.findMany({
      where: { incidentId: { in: candidateIds }, body: { not: null } },
      orderBy: { seq: "asc" },
    }),
  ]);

  const eventsByIncident = new Map<string, NewEvent[]>();
  for (const row of events) {
    const list = eventsByIncident.get(row.incidentId) ?? [];
    list.push(toEvent(row));
    eventsByIncident.set(row.incidentId, list);
  }

  return rows.map((row) => ({
    incident: toIncidentRecord(row),
    events: eventsByIncident.get(row.id) ?? [],
  }));
}
