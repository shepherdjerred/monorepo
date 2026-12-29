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

export const IncidentSummaryItemSchema = z.object({
  id: z.string().min(1),
  number: z.number().int().positive(),
  identifier: z.string().min(1),
  title: z.string().min(1),
  severity: z.string().optional(),
  status: z.string().optional(),
  systems: z.array(z.string()).optional(),
});

export const IncidentsListSchema = z.array(IncidentSummaryItemSchema);

export const SecurityFindingItemSchema = z.object({
  id: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string().min(1),
  severity: z.string().optional(),
  status: z.string().optional(),
  projectSlug: z.string().min(1),
});

export const SecurityFindingsListSchema = z.array(SecurityFindingItemSchema);

export const SecurityProjectsListSchema = z.array(
  z.object({
    id: z.string().min(1),
    slug: z.string().min(1),
    name: z.string().min(1),
  }),
);

export const SecurityPointsListSchema = z.array(
  z.object({
    id: z.string().min(1),
    title: z.string().min(1),
    lane: z.string().optional(),
    status: z.string().optional(),
    filePath: z.string().optional(),
  }),
);

export const MergeBatchItemSchema = z.object({
  id: z.string().min(1),
  state: z.string().min(1),
  mode: z.string().optional(),
  trainId: z.string().nullable().optional(),
  incidentId: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  members: z
    .array(
      z.object({
        pr: z.number().int().positive(),
        branch: z.string().optional(),
      }),
    )
    .default([]),
});

export const MergeBatchListSchema = itemsOf(MergeBatchItemSchema);

export const MergeTrainItemSchema = z.object({
  id: z.string().min(1),
  state: z.string().min(1),
  branchName: z.string().nullable().optional(),
  incidentId: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  members: z
    .array(
      z.object({
        batchId: z.string().min(1),
        prs: z.array(z.number().int().positive()).optional(),
        state: z.string().optional(),
      }),
    )
    .default([]),
});

export const MergeTrainListSchema = itemsOf(MergeTrainItemSchema);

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
