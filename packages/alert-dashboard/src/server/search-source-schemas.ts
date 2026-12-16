import { z } from "zod";

const itemsOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item) });

export const TrpcDataEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

export const TrackerIssueSearchResultSchema = itemsOf(
  z.object({
    identifier: z.string().min(1),
    title: z.string().min(1),
    team: z.object({ key: z.string().min(1) }).optional(),
    state: z.object({ name: z.string().min(1) }).optional(),
  }),
);

export const TrackerForumSearchResultSchema = itemsOf(
  z.object({
    id: z.string().min(1),
    identifier: z.string().min(1).optional(),
    kind: z.string().optional(),
    title: z.string().min(1),
    status: z.string().optional(),
  }),
);

export const ErrorsIssueListSchema = itemsOf(
  z.object({
    id: z.string().min(1),
    type: z.string().min(1).optional(),
    value: z.string().optional(),
    title: z.string().optional(),
    projectSlug: z.string().optional(),
    status: z.string().optional(),
  }),
);

export const DeliverySearchResponseSchema = itemsOf(
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    path: z.string().startsWith("/"),
    detail: z.string().optional(),
  }),
);

export const IncidentsListSchema = z.array(
  z.object({
    id: z.string().min(1),
    number: z.number().int().positive(),
    identifier: z.string().min(1),
    title: z.string().min(1),
    severity: z.string().optional(),
    status: z.string().optional(),
  }),
);

export const SecurityFindingsListSchema = z.array(
  z.object({
    id: z.string().min(1),
    identifier: z.string().min(1),
    title: z.string().min(1),
    severity: z.string().optional(),
    status: z.string().optional(),
    projectSlug: z.string().min(1),
  }),
);

export const TracesSearchSchema = itemsOf(
  z.object({
    traceId: z.string().min(1),
    service: z.string().nullable().optional(),
    rootSpanName: z.string().nullable().optional(),
    errorCount: z.number().int().nonnegative().optional(),
    rootServiceName: z.string().nullable().optional(),
    rootTraceName: z.string().nullable().optional(),
    status: z.string().optional(),
  }),
);

export const AgentsDiscoverSchema = z.object({
  query: z.string(),
  hits: z.array(
    z.object({
      kind: z.string().min(1),
      id: z.string().min(1),
      title: z.string().min(1),
      subtitle: z.string().nullable().optional(),
      agentKey: z.string().min(1).nullable().optional(),
      url: z.string().min(1).nullable().optional(),
    }),
  ),
});

export const ExperimentsListSchema = itemsOf(
  z.object({
    id: z.string().min(1),
    title: z.string().min(1),
    status: z.string().optional(),
  }),
);
