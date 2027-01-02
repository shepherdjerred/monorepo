import { requestTrpc, SecurityApiError } from "#client/api-wire.ts";
import {
  ProjectSummarySchema,
  ListFindingsInputSchema,
  FindingSummarySchema,
  GetFindingInputSchema,
  FindingDetailSchema,
} from "#shared/contract.ts";

export async function fetchProjectsForSearch(signal: AbortSignal) {
  return requestTrpc({
    method: "GET",
    procedure: "listProjects",
    output: ProjectSummarySchema.array(),
    signal,
  });
}

export async function fetchFindingsForSearch(
  search: string,
  signal: AbortSignal,
) {
  return requestTrpc({
    method: "GET",
    procedure: "listFindings",
    payload: ListFindingsInputSchema.parse({ search, limit: 50 }),
    output: FindingSummarySchema.array(),
    signal,
  });
}

export async function fetchFindingForSearch(ref: string, signal: AbortSignal) {
  try {
    return await requestTrpc({
      method: "GET",
      procedure: "getFinding",
      payload: GetFindingInputSchema.parse({ ref }),
      output: FindingDetailSchema,
      signal,
    });
  } catch (error) {
    if (error instanceof SecurityApiError && error.code === "NOT_FOUND") {
      return null;
    }
    throw error;
  }
}
