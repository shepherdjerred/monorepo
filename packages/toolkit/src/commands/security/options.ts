import { parseArgs } from "node:util";
import { z } from "zod";
import {
  EXPOSURE_LEVELS,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  POINT_STATUSES,
  REPRODUCTION_STATUSES,
  SECURITY_LANES,
  ExposureLevelSchema,
  FindingSeveritySchema,
  FindingStatusSchema,
  PointStatusSchema,
  ReproductionStatusSchema,
  SecurityLaneSchema,
  type ExposureLevel,
  type FindingSeverity,
  type FindingStatus,
  type PointStatus,
  type ReproductionStatus,
  type SecurityLane,
} from "@shepherdjerred/security/contract";

export const SECURITY_EXIT = {
  ok: 0,
  failure: 1,
  usage: 2,
} as const;

/** A caller mistake: exit 2 with the message, never a stack trace. */
export class SecurityUsageError extends Error {
  override readonly name = "SecurityUsageError";
}

const str = { type: "string" } as const;
const bool = { type: "boolean", default: false } as const;
const multi = { type: "string", multiple: true } as const;

export function parseSecurityArgs(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        json: bool,
        help: { type: "boolean", short: "h", default: false },
        url: str,
        "actor-key": str,
        "actor-kind": str,
        "actor-name": str,
        project: str,
        slug: str,
        name: str,
        "repo-url": str,
        "default-branch": str,
        description: str,
        "description-file": str,
        exposure: str,
        "path-glob": multi,
        "sort-order": str,
        submodule: str,
        "submodule-name": str,
        lane: str,
        status: multi,
        severity: multi,
        category: str,
        search: str,
        focus: bool,
        limit: str,
        file: str,
        key: str,
        title: str,
        "file-path": str,
        symbol: str,
        "line-start": str,
        "line-end": str,
        "verified-commit": str,
        notes: str,
        "notes-file": str,
        "metadata-json": str,
        from: str,
        to: str,
        relation: str,
        note: str,
        "scan-id": str,
        fingerprint: str,
        cwe: str,
        impact: str,
        reproduction: str,
        "reproduction-file": str,
        "reproduction-status": str,
        commit: str,
        "tracker-issue": str,
        "point-id": multi,
        kind: str,
        pr: str,
        scope: str,
        summary: str,
        "summary-file": str,
        "stats-json": str,
        "started-at": str,
        "finished-at": str,
        body: str,
        "body-file": str,
        tag: multi,
        mark: bool,
        "repo-root": str,
        reason: str,
      },
    });
  } catch (error) {
    throw new SecurityUsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

export type SecurityOptions = ReturnType<typeof parseSecurityArgs>["values"];

export function requireValue(value: string | undefined, label: string): string {
  if (value === undefined || value.trim() === "") {
    throw new SecurityUsageError(`${label} is required`);
  }
  return value.trim();
}

export function requirePositional(
  positionals: readonly string[],
  label: string,
): string {
  const first = positionals[0];
  if (first === undefined || first.trim() === "") {
    throw new SecurityUsageError(`${label} is required`);
  }
  return first.trim();
}

export function singleOption(
  values: readonly string[] | undefined,
  label: string,
): string | undefined {
  if (values === undefined || values.length === 0) return undefined;
  if (values.length > 1) {
    throw new SecurityUsageError(`${label} may only be specified once`);
  }
  return values[0];
}

export function positiveInt(
  raw: string | undefined,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/u.test(raw.trim())) {
    throw new SecurityUsageError(`${label} must be a positive integer`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new SecurityUsageError(`${label} must be a positive integer`);
  }
  return value;
}

export function signedInt(
  raw: string | undefined,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^-?\d+$/u.test(raw.trim())) {
    throw new SecurityUsageError(`${label} must be an integer`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) {
    throw new SecurityUsageError(`${label} must be an integer`);
  }
  return value;
}

export function clearable(
  value: string | undefined,
): string | null | undefined {
  if (value === undefined) return undefined;
  return value.trim().toLowerCase() === "none" ? null : value;
}

export function parseEnum<T extends string>(
  schema: z.ZodType<T>,
  raw: string | undefined,
  label: string,
  choices: readonly string[],
): T | undefined {
  if (raw === undefined) return undefined;
  const parsed = schema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new SecurityUsageError(
      `${label} must be one of ${choices.join(", ")}`,
    );
  }
  return parsed.data;
}

export function parseExposure(
  raw: string | undefined,
): ExposureLevel | undefined {
  return parseEnum(ExposureLevelSchema, raw, "--exposure", EXPOSURE_LEVELS);
}

export function parseLane(raw: string | undefined): SecurityLane | undefined {
  return parseEnum(SecurityLaneSchema, raw, "--lane", SECURITY_LANES);
}

export function parsePointStatus(
  raw: string | undefined,
): PointStatus | undefined {
  return parseEnum(PointStatusSchema, raw, "--status", POINT_STATUSES);
}

export function parseFindingSeverity(
  raw: string | undefined,
): FindingSeverity | undefined {
  return parseEnum(
    FindingSeveritySchema,
    raw,
    "--severity",
    FINDING_SEVERITIES,
  );
}

export function parseFindingStatus(
  raw: string | undefined,
): FindingStatus | undefined {
  return parseEnum(FindingStatusSchema, raw, "--status", FINDING_STATUSES);
}

export function parseReproductionStatus(
  raw: string | undefined,
): ReproductionStatus | undefined {
  return parseEnum(
    ReproductionStatusSchema,
    raw,
    "--reproduction-status",
    REPRODUCTION_STATUSES,
  );
}

export async function textInput(
  inlineValue: string | undefined,
  filePath: string | undefined,
  label: string,
  readStdin: () => Promise<string>,
): Promise<string | undefined> {
  if (inlineValue !== undefined && filePath !== undefined) {
    throw new SecurityUsageError(
      `Pass either --${label} or --${label}-file, not both`,
    );
  }
  if (filePath === undefined) return inlineValue;
  return filePath === "-" ? readStdin() : Bun.file(filePath).text();
}

export async function readJsonInput(
  filePath: string,
  readStdin: () => Promise<string>,
): Promise<unknown> {
  const rawText =
    filePath === "-" ? await readStdin() : await Bun.file(filePath).text();
  try {
    return JSON.parse(rawText);
  } catch (error) {
    throw new SecurityUsageError(
      `Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const JsonRecordInputSchema = z.record(z.string(), z.json());
export type JsonRecordInput = z.output<typeof JsonRecordInputSchema>;

export function parseJsonRecord(
  raw: string | undefined,
  label: string,
): JsonRecordInput | undefined {
  if (raw === undefined) return undefined;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (error) {
    throw new SecurityUsageError(
      `${label} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const checked = JsonRecordInputSchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new SecurityUsageError(`${label} must be a JSON object`);
  }
  return checked.data;
}
