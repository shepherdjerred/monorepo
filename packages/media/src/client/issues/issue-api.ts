import {
  CaseIdSchema,
  RequesterCaseSchema,
  RevisionSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";
import { readApi, writeApi } from "#client/api.ts";
import {
  MediaIssueDetailSchema,
  MediaIssueListResponseSchema,
  MediaIssueSummarySchema,
  type CreateMediaIssueRequest,
  type ListMediaIssuesQuery,
  type MediaIssueDetail,
  type MediaIssueListResponse,
  type MediaIssueSummary,
  type UpdateMediaIssueRequest,
} from "#shared/issues/contract.ts";

const SupportReportReceiptSchema = z.object({
  id: CaseIdSchema,
  revision: RevisionSchema,
});
const SupportHistorySchema = z.object({ items: z.array(RequesterCaseSchema) });

type ReportInput = {
  actorId: string;
  mediaId: string;
  body: CreateMediaIssueRequest;
};

export type ReportConfirmation =
  | { kind: "media"; issue: MediaIssueSummary }
  | { kind: "support"; id: string };

export const supportHistoryKey = (actorId: string) => [
  "support-reports",
  actorId,
];

export function fetchSupportHistory() {
  return readApi("/support/cases", SupportHistorySchema);
}

export async function reportIssue(
  input: ReportInput,
  writer: "support" | undefined,
): Promise<ReportConfirmation> {
  if (writer === undefined) {
    return { kind: "media", issue: await submitMediaIssue(input) };
  }
  const receipt = await writeApi({
    actorId: input.actorId,
    path: `/support/media/${encodeURIComponent(input.mediaId)}/reports`,
    body: input.body,
    schema: SupportReportReceiptSchema,
    method: "POST",
  });
  return { kind: "support", id: receipt.id };
}

export function issuesListPath(query: ListMediaIssuesQuery): string {
  const params = new URLSearchParams();
  if (query.scope !== undefined) params.set("scope", query.scope);
  if (query.state !== undefined) params.set("state", query.state);
  if (query.category !== undefined) params.set("category", query.category);
  if (query.mediaId !== undefined) params.set("mediaId", query.mediaId);
  const qs = params.toString();
  return qs.length === 0 ? "/issues" : `/issues?${qs}`;
}

export function fetchMediaIssues(
  query: ListMediaIssuesQuery,
): Promise<MediaIssueListResponse> {
  return readApi(issuesListPath(query), MediaIssueListResponseSchema);
}

export function fetchMediaIssueDetail(
  issueId: string,
): Promise<MediaIssueDetail> {
  return readApi(
    `/issues/${encodeURIComponent(issueId)}`,
    MediaIssueDetailSchema,
  );
}

export function submitMediaIssue(input: {
  actorId: string;
  mediaId: string;
  body: CreateMediaIssueRequest;
}): Promise<MediaIssueSummary> {
  return writeApi({
    actorId: input.actorId,
    path: `/media/${encodeURIComponent(input.mediaId)}/issues`,
    body: input.body,
    schema: MediaIssueSummarySchema,
    method: "POST",
  });
}

export function patchMediaIssue(input: {
  actorId: string;
  issueId: string;
  body: UpdateMediaIssueRequest;
}): Promise<MediaIssueDetail> {
  return writeApi({
    actorId: input.actorId,
    path: `/issues/${encodeURIComponent(input.issueId)}`,
    body: input.body,
    schema: MediaIssueDetailSchema,
    method: "PATCH",
  });
}
