import { readApi, writeApi } from "#client/api.ts";
import {
  MediaSupportHistorySchema,
  MediaSupportReportReceiptSchema,
  type CreateMediaIssueRequest,
} from "#shared/issues/contract.ts";

export const supportHistoryKey = (actorId: string) => [
  "support-reports",
  actorId,
];

export function fetchSupportHistory() {
  return readApi("/support/cases", MediaSupportHistorySchema);
}

export function reportIssue(input: {
  actorId: string;
  mediaId: string;
  body: CreateMediaIssueRequest;
}) {
  return writeApi({
    actorId: input.actorId,
    path: `/support/media/${encodeURIComponent(input.mediaId)}/reports`,
    body: input.body,
    schema: MediaSupportReportReceiptSchema,
    method: "POST",
  });
}
