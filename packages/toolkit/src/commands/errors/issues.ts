import {
  getEvent,
  getEventStacktrace,
  getEventStacktraceJson,
  getIssue,
  getIssueEvents,
  getIssues,
  type ErrorsIssuesQuery,
} from "#lib/errors/client.ts";
import type { ErrorsRequestOptions } from "#lib/errors/http.ts";
import type {
  IssueDetail,
  IssueListItem,
} from "@shepherdjerred/errors/contract";
import {
  formatEventContextLines,
  formatEventDetailMarkdown,
  formatEventFactLines,
  type EventListItem,
} from "@shepherdjerred/errors/event-contract";
import { formatJson } from "#lib/output/formatter.ts";

export type IssuesCommandOptions = ErrorsIssuesQuery &
  ErrorsRequestOptions & {
    readonly json?: boolean | undefined;
  };

export type SingleCommandOptions = ErrorsRequestOptions & {
  readonly json?: boolean | undefined;
};

function formatIssueLine(issue: IssueListItem): string {
  const lines: string[] = [];
  lines.push(`- **${issue.type}**: ${issue.value}`);
  lines.push(`  - ID: ${issue.id}`);
  lines.push(`  - Project: ${issue.projectName} (\`${issue.projectSlug}\`)`);
  lines.push(
    `  - State: ${issue.state}${issue.regressedCount > 0 ? ` (regressed ${String(issue.regressedCount)}x)` : ""}`,
  );
  lines.push(
    `  - Events: ${String(issue.digestedEventCount)} digested, ${String(issue.storedEventCount)} stored`,
  );
  lines.push(`  - Last seen: ${issue.lastSeen}`);
  if (issue.trackerIssueIdentifier !== null) {
    lines.push(`  - Tracker: ${issue.trackerIssueIdentifier}`);
  }
  return lines.join("\n");
}

function formatIssuesMarkdown(issues: readonly IssueListItem[]): string {
  const lines: string[] = [];
  lines.push("## Errors Issues");
  lines.push("");
  if (issues.length === 0) {
    lines.push("No issues found.");
    return lines.join("\n");
  }
  for (const issue of issues) {
    lines.push(formatIssueLine(issue));
    lines.push("");
  }
  lines.push("---");
  lines.push("To view issue details:");
  lines.push("```bash");
  lines.push("toolkit errors issue <ISSUE_UUID>");
  lines.push("```");
  return lines.join("\n");
}

function formatIssueDetailMarkdown(issue: IssueDetail): string {
  const lines: string[] = [
    `## Issue: ${issue.type}`,
    "",
    `- **ID:** ${issue.id}`,
    `- **Project:** ${issue.projectName} (\`${issue.projectSlug}\`)`,
    `- **State:** ${issue.state}`,
    `- **Level:** ${issue.level}`,
    ...(issue.resolvedInRelease === null
      ? []
      : [`- **Resolved in release:** ${issue.resolvedInRelease}`]),
    ...(issue.trackerIssueIdentifier === null
      ? []
      : [`- **Tracker issue:** ${issue.trackerIssueIdentifier}`]),
    `- **Events:** ${String(issue.digestedEventCount)} digested, ${String(issue.storedEventCount)} stored (regressed: ${String(issue.regressedCount)})`,
    `- **First seen:** ${issue.firstSeen}`,
    `- **Last seen:** ${issue.lastSeen}`,
    ...(issue.transaction.length > 0
      ? [`- **Transaction:** ${issue.transaction}`]
      : []),
    "",
    "### Value",
    "",
    "```",
    issue.value,
    "```",
  ];
  const { latestEvent } = issue;
  if (latestEvent !== null) {
    lines.push(
      "",
      `### Latest Event: ${latestEvent.eventId}`,
      "",
      ...formatEventFactLines(latestEvent),
      ...(latestEvent.stacktraceMd.length > 0
        ? [
            "",
            "### Latest Event Stacktrace",
            "",
            latestEvent.stacktraceMd.trimEnd(),
          ]
        : []),
      ...formatEventContextLines(latestEvent),
    );
  }
  return lines.join("\n");
}

function formatEventsMarkdown(events: readonly EventListItem[]): string {
  if (events.length === 0) return "## Issue Events\n\nNo events found.";
  return [
    "## Issue Events",
    "",
    ...events.map(
      (event) =>
        `- **${event.eventId}** (id: \`${event.id}\`, level: ${event.level}, timestamp: ${event.timestamp})`,
    ),
  ].join("\n");
}

export async function issuesCommand(
  options: IssuesCommandOptions = {},
): Promise<void> {
  const issues = await getIssues(options, { baseUrl: options.baseUrl });
  console.log(
    options.json === true ? formatJson(issues) : formatIssuesMarkdown(issues),
  );
}

export async function issueCommand(
  id: string,
  options: SingleCommandOptions = {},
): Promise<void> {
  const issue = await getIssue(id, { baseUrl: options.baseUrl });
  console.log(
    options.json === true
      ? formatJson(issue)
      : formatIssueDetailMarkdown(issue),
  );
}

export async function eventsCommand(
  issueId: string,
  options: SingleCommandOptions & { readonly limit?: number | undefined } = {},
): Promise<void> {
  const events = await getIssueEvents(
    issueId,
    { limit: options.limit },
    { baseUrl: options.baseUrl },
  );
  console.log(
    options.json === true ? formatJson(events) : formatEventsMarkdown(events),
  );
}

export async function eventCommand(
  eventId: string,
  options: SingleCommandOptions = {},
): Promise<void> {
  const event = await getEvent(eventId, { baseUrl: options.baseUrl });
  console.log(
    options.json === true
      ? formatJson(event)
      : formatEventDetailMarkdown(event),
  );
}

export async function stacktraceCommand(
  eventId: string,
  options: SingleCommandOptions = {},
): Promise<void> {
  if (options.json === true) {
    const jsonResult = await getEventStacktraceJson(eventId, {
      baseUrl: options.baseUrl,
    });
    console.log(formatJson(jsonResult));
    return;
  }
  const markdown = await getEventStacktrace(eventId, {
    baseUrl: options.baseUrl,
  });
  console.log(markdown);
}
