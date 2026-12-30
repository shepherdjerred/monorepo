import { parseArgs } from "node:util";
import { z } from "zod";
import { entityRefToIncidentLink } from "@shepherdjerred/ops-clients/entity-link/index.ts";
import {
  IncidentLinkInputSchema,
  IncidentSystemSchema,
  type IncidentLinkInput,
  type IncidentSuspect,
  type IncidentSystem,
} from "@shepherdjerred/incidents/contract";

export const IncidentActionSchema = z.enum([
  "list",
  "check",
  "view",
  "show",
  "declare",
  "update",
  "status",
  "edit",
  "link",
  "join",
  "leave",
  "take",
  "claim",
  "handoff",
  "release",
  "resolve",
  "reopen",
  "watch",
  "wait",
  "sweep",
]);
export type IncidentAction = z.infer<typeof IncidentActionSchema>;

/**
 * Exit codes. 0-8 keep their toolkit-wide meanings (2 usage, 6 timeout);
 * 10-15 are incident outcomes a script or agent branches on.
 */
export const INCIDENT_EXIT = {
  ok: 0,
  failure: 1,
  usage: 2,
  timeout: 6,
  /** `check`: a relevant open incident exists. */
  open: 10,
  /** `check`/`wait`: you likely caused it and nobody commands it; take it. */
  suspect: 11,
  /** `wait`: you are the commander (already, or took command with `--no-spawn`). */
  commander: 12,
  /** `declare`: an open incident already covers the system; join or wait on it. */
  duplicate: 13,
  /** A stale `--expected-revision`; re-read and retry. */
  stale: 14,
  /** `take`/`claim`: someone else holds command or the lease, or the grace has not passed. */
  notTaken: 15,
} as const;

/** A caller mistake: exit 2 with the message, never a stack. */
export class IncidentUsageError extends Error {
  override readonly name = "IncidentUsageError";
}

const string = { type: "string" } as const;
const boolean = { type: "boolean", default: false } as const;
const multiple = { type: "string", multiple: true } as const;

export function parseIncidentArgs(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        json: boolean,
        "hub-url": string,
        "actor-key": string,
        "actor-kind": string,
        "actor-name": string,
        state: string,
        kind: string,
        system: multiple,
        limit: string,
        title: string,
        summary: string,
        impact: string,
        severity: string,
        component: multiple,
        "exit-condition": string,
        link: multiple,
        "suspect-pr": string,
        "suspect-commit": string,
        "suspect-branch": string,
        "clear-suspect": boolean,
        take: boolean,
        start: string,
        end: string,
        body: string,
        "body-file": string,
        note: string,
        "note-file": string,
        "expected-revision": string,
        ref: string,
        url: string,
        force: boolean,
        spawn: boolean,
        "no-spawn": boolean,
        "dispatch-handle": string,
        to: string,
        "until-resolved": boolean,
        "timeout-sec": string,
      },
    });
  } catch (error) {
    throw new IncidentUsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
}
export type IncidentOptions = ReturnType<typeof parseIncidentArgs>["values"];

export function requireValue(value: string | undefined, label: string): string {
  if (value === undefined || value.trim() === "")
    throw new IncidentUsageError(`${label} is required`);
  return value;
}

export function refArg(positionals: string[], action: string): string {
  return requireValue(positionals[0], `toolkit incident ${action} <INC-N>`);
}

export function systemsOf(options: IncidentOptions): IncidentSystem[] {
  return (options.system ?? []).flatMap((value) =>
    value.split(",").map((item) => {
      const parsed = IncidentSystemSchema.safeParse(item.trim());
      if (!parsed.success)
        throw new IncidentUsageError(
          `Unknown system ${item}; use one of ${IncidentSystemSchema.options.join(", ")}`,
        );
      return parsed.data;
    }),
  );
}

export function revisionOf(options: IncidentOptions): number | undefined {
  const raw = options["expected-revision"];
  if (raw === undefined) return undefined;
  const parsed = z.coerce.number().int().nonnegative().safeParse(raw);
  if (!parsed.success)
    throw new IncidentUsageError("--expected-revision must be an integer");
  return parsed.data;
}

export function positiveInt(
  raw: string | undefined,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = z.coerce.number().int().positive().safeParse(raw);
  if (!parsed.success)
    throw new IncidentUsageError(`${label} must be a positive integer`);
  return parsed.data;
}

/** `--link <entity-ref>` or `--link kind=ref[,url]`, e.g. `AI-123` or `pr=5144,https://github.com/o/r/pull/5144`. */
export function parseLink(value: string): IncidentLinkInput {
  const equals = value.indexOf("=");
  if (equals <= 0) {
    const entityLink = entityRefToIncidentLink(value);
    if (entityLink !== null) return entityLink;
    throw new IncidentUsageError(
      `--link ${value}: expected <entity-ref> (e.g. AI-123, PR-7895, INC-45, FM-1125, EXP-7, ERR-9, SEC-3, MB-1216, go/foo) or kind=ref[,url] (kinds: pr, pipeline, alert, tracker-issue, forum-thread, delivery-deployment, commit, url)`,
    );
  }
  const kind = value.slice(0, equals);
  const rest = value.slice(equals + 1);
  const comma = rest.indexOf(",http");
  const ref = comma === -1 ? rest : rest.slice(0, comma);
  const url = comma === -1 ? undefined : rest.slice(comma + 1);
  const parsed = IncidentLinkInputSchema.safeParse({
    kind,
    ref,
    ...(url === undefined ? {} : { url }),
  });
  if (!parsed.success)
    throw new IncidentUsageError(
      `--link ${value}: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`,
    );
  return parsed.data;
}

/** `link --link <entity-ref|kind=ref[,url]>` or `link --kind K --ref R [--url U] [--title T]`. */
export function linkFromOptions(options: IncidentOptions): IncidentLinkInput {
  const rawLinks = options.link ?? [];
  if (rawLinks.length > 1)
    throw new IncidentUsageError("link takes at most one --link");
  const shorthand = rawLinks[0];
  if (
    shorthand !== undefined &&
    (options.kind !== undefined || options.ref !== undefined)
  )
    throw new IncidentUsageError("Use either --link or --kind/--ref, not both");
  const base =
    shorthand === undefined
      ? parseLink(
          `${requireValue(options.kind, "--kind")}=${requireValue(options.ref, "--ref")}`,
        )
      : parseLink(shorthand);
  const link = IncidentLinkInputSchema.safeParse({
    ...base,
    ...(options.url === undefined ? {} : { url: options.url }),
    ...(options.title === undefined ? {} : { title: options.title }),
  });
  if (!link.success)
    throw new IncidentUsageError(
      `link: ${link.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`,
    );
  return link.data;
}

export function suspectOf(
  options: IncidentOptions,
): IncidentSuspect | undefined {
  const pr = positiveInt(options["suspect-pr"], "--suspect-pr");
  const commit = options["suspect-commit"]?.trim().toLowerCase();
  const branch = options["suspect-branch"]?.trim();
  if (pr === undefined && commit === undefined && branch === undefined)
    return undefined;
  if (commit !== undefined && !/^[0-9a-f]{7,40}$/u.test(commit))
    throw new IncidentUsageError(
      "--suspect-commit must be a 7-40 character hex SHA",
    );
  return {
    ...(pr === undefined ? {} : { prNumber: pr }),
    ...(commit === undefined ? {} : { commitSha: commit }),
    ...(branch === undefined || branch === "" ? {} : { branch }),
  };
}

/** `--timeout-sec N` as milliseconds. */
export function timeoutMsOf(options: IncidentOptions): number | undefined {
  const seconds = positiveInt(options["timeout-sec"], "--timeout-sec");
  return seconds === undefined ? undefined : seconds * 1000;
}
