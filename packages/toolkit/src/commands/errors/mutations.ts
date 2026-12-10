import {
  createTrackerIssue,
  updateIssuesState,
  type CreateTrackerIssueArgs,
} from "#lib/errors/client.ts";
import type { ErrorsRequestOptions } from "#lib/errors/http.ts";
import type { IssueState } from "@shepherdjerred/errors/contract";
import { formatJson } from "#lib/output/formatter.ts";

export type MutationCommandOptions = ErrorsRequestOptions & {
  readonly json?: boolean | undefined;
};

export async function updateIssueStateCommand(
  ids: readonly string[],
  state: IssueState,
  options: MutationCommandOptions & {
    readonly resolvedInRelease?: string | undefined;
  } = {},
): Promise<void> {
  const result = await updateIssuesState(
    {
      ids,
      state,
      resolvedInRelease: options.resolvedInRelease,
    },
    { baseUrl: options.baseUrl },
  );
  if (options.json === true) {
    console.log(formatJson(result));
    return;
  }
  console.log(`Updated ${String(result.updatedCount)} issue(s) to ${state}.`);
}

export async function trackerIssueCommand(
  issueId: string,
  args: CreateTrackerIssueArgs,
  options: MutationCommandOptions = {},
): Promise<void> {
  const result = await createTrackerIssue(issueId, args, {
    baseUrl: options.baseUrl,
  });
  if (options.json === true) {
    console.log(formatJson(result));
    return;
  }
  const verb = result.created ? "Created" : "Linked existing";
  console.log(
    `${verb} Tracker issue ${result.trackerIssueIdentifier}: ${result.trackerUrl}`,
  );
}
