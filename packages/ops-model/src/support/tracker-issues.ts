import { z } from "zod";
import { TrackerIdSchema, WriteCaseSchema } from "./contract.ts";

export const TRACKER_SUPPORT_ISSUES_SCOPE = "tracker:support-issues";
export const TRACKER_SUPPORT_SEARCH_PROCEDURE = "supportIssues.search";
export const TRACKER_SUPPORT_CREATE_PROCEDURE = "supportIssues.create";

export const TrackerSearchInputSchema = z.strictObject({
  query: z.string().trim().min(2).max(120),
});

export const TrackerIssueRefSchema = z.strictObject({ id: TrackerIdSchema });

export const TrackerSearchResultSchema = z.strictObject({
  items: z
    .array(TrackerIssueRefSchema.extend({ title: z.string().min(1).max(500) }))
    .max(12),
});

export const TrackerCreateFromSupportSchema = WriteCaseSchema.extend({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(1500),
}).strict();

export const TrackerSupportCreateInputSchema =
  TrackerCreateFromSupportSchema.pick({
    id: true,
    requestId: true,
    title: true,
    summary: true,
  });

type TrackerIssueResponse<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: "CONFLICT" | "SERVICE_UNAVAILABLE";
      readonly message: string;
    };

export type TrackerIssueClient = {
  readonly search: (
    input: z.output<typeof TrackerSearchInputSchema>,
  ) => Promise<
    TrackerIssueResponse<z.output<typeof TrackerSearchResultSchema>>
  >;
  readonly create: (
    input: z.output<typeof TrackerSupportCreateInputSchema>,
  ) => Promise<TrackerIssueResponse<z.output<typeof TrackerIssueRefSchema>>>;
};
