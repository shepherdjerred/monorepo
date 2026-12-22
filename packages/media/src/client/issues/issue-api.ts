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
