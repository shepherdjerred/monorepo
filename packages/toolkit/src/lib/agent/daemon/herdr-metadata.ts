import type {
  ExtendedAgentLinkInput,
  HeartbeatWorktree,
} from "@shepherdjerred/agent-identity/registry-contract";
import type { HerdrLocation, HerdrTerminal } from "#lib/agent/herdr.ts";
import type { HerdrLabelMetadataFields } from "#lib/agent/herdr/labels.ts";
import { nonEmpty } from "#lib/agent/identity-subagent.ts";
import type { LocalSessionRecord } from "#lib/agent/state.ts";

export type HeartbeatIdentity = {
  readonly harness: string;
  readonly coreId: string;
  readonly key: string;
  readonly displayName: string;
};

export type EntryMetadataInput = {
  readonly terminal: HerdrTerminal;
  readonly location: HerdrLocation | undefined;
  readonly session: LocalSessionRecord | undefined;
  readonly worktree: HeartbeatWorktree | undefined;
  readonly host: string;
  readonly machineId: string;
  readonly platform: string;
};

export function firstNonEmpty(
  ...values: readonly (string | null | undefined)[]
): string | undefined {
  return values.map((v) => nonEmpty(v)).find((v) => v !== undefined);
}

export function fieldOf<T, K extends keyof T>(
  obj: T | null | undefined,
  key: K,
) {
  return obj === undefined || obj === null ? undefined : obj[key];
}

export function compactDefined<T>(
  entries: Readonly<Record<string, T | null | undefined>>,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

function sessionMetadataFields(
  session: LocalSessionRecord | undefined,
  labels: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return compactDefined({
    harnessVersion: session?.harnessVersion,
    model: session?.model,
    effort: session?.effort,
    sessionId: session?.sessionId,
    sessionFile: session?.sessionFile,
    launchId:
      nonEmpty(session?.launchId) ?? nonEmpty(labels?.["sj.usage.launch"]),
    plan: session?.plan,
    parentKey: session?.parentKey,
  });
}

function locationMetadataFields(
  loc: HerdrLocation | undefined,
  labels: Readonly<Record<string, string>> | undefined,
  session: LocalSessionRecord | undefined,
): Record<string, string> {
  return compactDefined({
    herdrSpace: firstNonEmpty(
      fieldOf(loc, "spaceId"),
      fieldOf(labels, "herdr.space"),
      fieldOf(session, "herdrSpace"),
    ),
    herdrSpaceName: firstNonEmpty(
      fieldOf(loc, "spaceName"),
      fieldOf(session, "herdrSpaceName"),
    ),
    herdrTab: firstNonEmpty(
      fieldOf(loc, "tabId"),
      fieldOf(labels, "herdr.tab"),
      fieldOf(session, "herdrTab"),
    ),
    herdrTabName: firstNonEmpty(
      fieldOf(loc, "tabName"),
      fieldOf(session, "herdrTabName"),
    ),
    herdrPane: firstNonEmpty(
      fieldOf(loc, "pane"),
      fieldOf(session, "herdrPane"),
    ),
  });
}

function gitMetadataFields(
  terminal: HerdrTerminal,
  session: LocalSessionRecord | undefined,
  worktree: HeartbeatWorktree | undefined,
): Record<string, string> {
  return compactDefined({
    branch: fieldOf(worktree, "branch") ?? fieldOf(session, "branch"),
    worktree: fieldOf(worktree, "path") ?? fieldOf(session, "worktree"),
    repoHead: fieldOf(worktree, "headSha"),
    cwd: terminal.cwd ?? fieldOf(session, "cwd"),
  });
}

export function buildEntryMetadata(
  input: EntryMetadataInput,
  identity: HeartbeatIdentity,
  parentKey: string | undefined,
  labelFields: HerdrLabelMetadataFields,
) {
  const { terminal, location, session, worktree } = input;
  return {
    harness: identity.harness,
    hostname: fieldOf(session, "hostname") ?? input.host,
    machineId: fieldOf(session, "machineId") ?? input.machineId,
    platform: input.platform,
    herdrCoreId: identity.coreId,
    hcTerminal: terminal.bare,
    hcAddress:
      firstNonEmpty(fieldOf(session, "hcAddress"), terminal.address) ??
      terminal.address,
    ...sessionMetadataFields(session, terminal.labels),
    ...locationMetadataFields(location, terminal.labels, session),
    ...labelFields,
    ...gitMetadataFields(terminal, session, worktree),
    // Unknown parents stay absent. Null would overwrite a stored parentKey.
    ...compactDefined({ parentKey }),
  };
}

export function mergeIssueLink(
  existingLinks: readonly ExtendedAgentLinkInput[] | undefined,
  herdrIssue: string | undefined,
): ExtendedAgentLinkInput[] | undefined {
  const links = existingLinks === undefined ? [] : [...existingLinks];
  if (
    herdrIssue !== undefined &&
    !links.some(
      (link) => link.kind === "tracker_issue" && link.ref === herdrIssue,
    )
  ) {
    links.push({
      kind: "tracker_issue",
      ref: herdrIssue,
      role: "assigned",
      source: "herdr-label",
    });
  }
  return links.length === 0 ? undefined : links;
}
