import { parsePermissionKey, type Permission } from "@scout-for-lol/data";
import { z } from "zod";
import { accessSummary } from "#src/lib/server/manage.ts";

/** The names a sentence may use for the ids in an entry. */
export type AuditNames = {
  targetChannelId: string | null;
  /** "#match-reports", or undefined for a channel that can't be named. */
  channel: (channelId: string) => string | undefined;
  person: (discordUserId: string) => string | undefined;
};

/** The payload fields a sentence can use; anything else in it is ignored. */
const SubjectSchema = z
  .object({
    alias: z.string().optional(),
    newAlias: z.string().optional(),
    previousAlias: z.string().optional(),
    isMuted: z.boolean().optional(),
    title: z.string().optional(),
    playerAlias: z.string().optional(),
    sourceAlias: z.string().optional(),
    targetAlias: z.string().optional(),
    fromPlayerAlias: z.string().optional(),
    toPlayerAlias: z.string().optional(),
    toChannelId: z.string().optional(),
    targetUserId: z.string().optional(),
    role: z.string().optional(),
    permissions: z.array(z.string()).optional(),
  })
  .loose();

type Subject = z.infer<typeof SubjectSchema>;

/** What each action says when the entry names nothing. */
const PLAIN: Readonly<Record<string, string>> = {
  SUBSCRIPTION_ADD: "added a player",
  SUBSCRIPTION_REMOVE: "removed a player",
  SUBSCRIPTION_ADD_CHANNEL: "added a channel",
  SUBSCRIPTION_MOVE: "moved posts",
  SUBSCRIPTION_SET_FILTERS: "changed games",
  SUBSCRIPTION_BULK_SET_FILTERS: "changed games posted",
  SUBSCRIPTION_SET_MUTED: "muted or unmuted a player",
  PLAYER_CREATE: "added a player",
  PLAYER_RENAME: "renamed a player",
  PLAYER_DELETE: "removed a player",
  PLAYER_MERGE: "merged two players",
  PLAYER_LINK_DISCORD: "linked Discord",
  PLAYER_UNLINK_DISCORD: "unlinked Discord",
  ACCOUNT_ADD: "added a Riot account",
  ACCOUNT_DELETE: "removed a Riot account",
  ACCOUNT_TRANSFER: "moved a Riot account",
  ACCOUNT_UPDATE: "edited a Riot account",
  ROLE_GRANT: "gave access",
  ROLE_REVOKE: "removed access",
  REPORT_CREATE: "added a report",
  REPORT_UPDATE: "changed a report",
  COMPETITION_CREATE: "started a competition",
};

type Phrase = (
  subject: Subject,
  names: AuditNames | undefined,
) => string | null;

function channelOf(names: AuditNames | undefined, id?: string | null) {
  const channelId = id ?? names?.targetChannelId;
  return channelId === null || channelId === undefined
    ? undefined
    : names?.channel(channelId);
}

/** "added Sable to #match-reports", or without the channel when unknown. */
function about(verb: string, joiner: string): Phrase {
  return ({ alias }, names) => {
    if (alias === undefined) return null;
    const channel = channelOf(names);
    return channel === undefined
      ? `${verb} ${alias}`
      : `${verb} ${alias} ${joiner} ${channel}`;
  };
}

function named(
  value: string | undefined,
  words: (value: string) => string,
): string | null {
  return value === undefined ? null : words(value);
}

function grantedPermissions(keys: readonly string[]): Permission[] {
  return keys.flatMap((key) => parsePermissionKey(key) ?? []);
}

function personOf(subject: Subject, names: AuditNames) {
  return subject.targetUserId === undefined
    ? "someone"
    : (names.person(subject.targetUserId) ?? "someone");
}

const grant: Phrase = (subject, names) => {
  if (names === undefined) return null;
  const person = personOf(subject, names);
  if (subject.role === "admin") return `let ${person} manage everything`;
  const permissions = grantedPermissions(subject.permissions ?? []);
  return permissions.length === 0
    ? `gave ${person} access`
    : `let ${person} ${accessSummary(permissions).replace(/^Can /, "")}`;
};

const revoke: Phrase = (subject, names) => {
  if (names === undefined) return null;
  const person = personOf(subject, names);
  return subject.permissions === undefined
    ? `removed ${person}’s access`
    : `removed some of ${person}’s access`;
};

const added = about("added", "to");

const PHRASES: Readonly<Record<string, Phrase>> = {
  SUBSCRIPTION_ADD: added,
  SUBSCRIPTION_ADD_CHANNEL: added,
  PLAYER_CREATE: added,
  SUBSCRIPTION_REMOVE: about("removed", "from"),
  SUBSCRIPTION_SET_FILTERS: about("changed games for", "in"),
  SUBSCRIPTION_MOVE: ({ alias, toChannelId }, names) => {
    if (alias === undefined) return null;
    const channel = channelOf(names, toChannelId);
    return channel === undefined
      ? `moved posts for ${alias}`
      : `moved ${alias} to ${channel}`;
  },
  SUBSCRIPTION_SET_MUTED: ({ alias, isMuted }) =>
    isMuted === undefined
      ? null
      : `${isMuted ? "muted" : "unmuted"} ${alias ?? "a player"}`,
  PLAYER_RENAME: ({ previousAlias, newAlias }) =>
    previousAlias === undefined || newAlias === undefined
      ? null
      : `renamed ${previousAlias} to ${newAlias}`,
  PLAYER_DELETE: about("removed", "from"),
  PLAYER_MERGE: ({ sourceAlias, targetAlias }) =>
    sourceAlias === undefined || targetAlias === undefined
      ? null
      : `merged ${sourceAlias} into ${targetAlias}`,
  PLAYER_LINK_DISCORD: ({ alias }) =>
    named(alias, (name) => `linked Discord for ${name}`),
  PLAYER_UNLINK_DISCORD: ({ alias }) =>
    named(alias, (name) => `unlinked Discord for ${name}`),
  ACCOUNT_ADD: ({ playerAlias, alias }) =>
    named(playerAlias ?? alias, (name) => `added a Riot account for ${name}`),
  ACCOUNT_DELETE: ({ playerAlias }) =>
    named(playerAlias, (name) => `removed a Riot account from ${name}`),
  ACCOUNT_UPDATE: ({ playerAlias }) =>
    named(playerAlias, (name) => `edited a Riot account for ${name}`),
  ACCOUNT_TRANSFER: ({ fromPlayerAlias, toPlayerAlias }) =>
    fromPlayerAlias === undefined || toPlayerAlias === undefined
      ? null
      : `moved a Riot account from ${fromPlayerAlias} to ${toPlayerAlias}`,
  ROLE_GRANT: grant,
  ROLE_REVOKE: revoke,
  REPORT_CREATE: ({ title }) => named(title, (name) => `added ${name}`),
  REPORT_UPDATE: ({ title }) => named(title, (name) => `changed ${name}`),
  COMPETITION_CREATE: ({ title }) => named(title, (name) => `started ${name}`),
};

/** One audit entry as words after the actor's name: "added Sable". */
export function auditPhrase(
  action: string,
  payload: unknown,
  names?: AuditNames,
): string {
  const parsed = SubjectSchema.safeParse(payload);
  const subject = parsed.success ? parsed.data : {};
  return (
    PHRASES[action]?.(subject, names) ??
    PLAIN[action] ??
    action.toLowerCase().replaceAll("_", " ")
  );
}

export type AuditKind = "players" | "channels" | "reports" | "access";

const CHANNEL_ACTIONS: ReadonlySet<string> = new Set([
  "SUBSCRIPTION_ADD",
  "SUBSCRIPTION_ADD_CHANNEL",
  "SUBSCRIPTION_REMOVE",
  "SUBSCRIPTION_MOVE",
  "SUBSCRIPTION_BULK_SET_FILTERS",
]);

/** Whether an entry belongs under one of the history filters. */
export function isAuditKind(action: string, kind: AuditKind): boolean {
  if (kind === "channels") return CHANNEL_ACTIONS.has(action);
  if (kind === "reports") return action.startsWith("REPORT_");
  if (kind === "access") return action.startsWith("ROLE_");
  return ["PLAYER_", "ACCOUNT_", "SUBSCRIPTION_"].some((prefix) =>
    action.startsWith(prefix),
  );
}

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "long" });
const MONTH_DAY = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
});
const MONTH_DAY_YEAR = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric",
});

function startOfDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

/** The heading a day's entries sit under, in the reader's own time zone. */
export function dayLabel(atMs: number, nowMs: number): string {
  const at = new Date(atMs);
  const now = new Date(nowMs);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return WEEKDAY.format(at);
  return at.getFullYear() === now.getFullYear()
    ? MONTH_DAY.format(at)
    : MONTH_DAY_YEAR.format(at);
}
