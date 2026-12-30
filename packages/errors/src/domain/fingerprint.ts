import { createHash } from "node:crypto";
import type {
  NormalizedSentryEvent,
  NormalizedStackFrame,
} from "#domain/envelope-normalize.ts";
import { eventOperation } from "#domain/event-context.ts";
import {
  messagePattern,
  normalizeRetainedWorkerNames,
} from "#domain/message-pattern.ts";

const DEFAULT_FINGERPRINT_TOKENS = new Set(["{{ default }}", "{{default}}"]);
const PRISMA_EXCEPTION_TYPE = /^(?:PrismaClient\w*|DriverAdapterError)$/u;
const PRISMA_RUNTIME_FRAME = /(?:^|\/)@prisma\//u;

export type IssueSummary = {
  readonly type: string;
  readonly value: string;
  readonly transaction: string;
  readonly level: string;
};

function stripUrlOriginAndParams(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//iu.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.pathname;
    } catch {
      // Fall back to query/hash stripping below
    }
  }
  const withoutScheme = trimmed.replace(
    /^(?:webpack-internal|webpack|vite|app|file):\/+/iu,
    "/",
  );
  const hashIdx = withoutScheme.indexOf("#");
  const noHash =
    hashIdx === -1 ? withoutScheme : withoutScheme.slice(0, hashIdx);
  const queryIdx = noHash.indexOf("?");
  return queryIdx === -1 ? noHash : noHash.slice(0, queryIdx);
}

export function normalizeFrameLocation(
  rawLocation: string | null | undefined,
): string {
  if (rawLocation === undefined || rawLocation === null) {
    return "<anonymous>";
  }
  const stripped = stripUrlOriginAndParams(rawLocation)
    .replaceAll("\\", "/")
    .replace(/^\/(?:\$bunfs\/root|app)\//u, "")
    .replace(/:\d+(?::\d+)?$/u, "")
    .replace(/[-.]\w{6,16}\.(m?js|cjs|tsx?|jsx?)$/u, ".$1")
    .replaceAll(/\/{2,}/gu, "/")
    .trim();

  return stripped.length > 0 ? stripped : "<anonymous>";
}

export function normalizeFunctionName(fn: string | null | undefined): string {
  if (fn === undefined || fn === null) {
    return "<anonymous>";
  }
  const trimmed = fn.trim();
  return trimmed === "?" || trimmed.length === 0 ? "<anonymous>" : trimmed;
}

/** The message pattern of `previousFingerprint`. Changing it splits old issues. */
export function parameterizeMessage(raw: string): string {
  return raw
    .replaceAll(
      /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/gu,
      "<ts>",
    )
    .replaceAll(/https?:\/\/[^\s"'<>)+]+/giu, "<url>")
    .replaceAll(
      /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/giu,
      "<uuid>",
    )
    .replaceAll(/\b[\da-f]{16,}\b/giu, "<hex>")
    .replaceAll(/\b\d+\b/gu, "<num>");
}

type GroupingComponents = {
  readonly current: readonly string[];
  /** What the same event grouped by before, when that differs. */
  readonly previous: readonly string[] | null;
};

function computeFrameComponents(
  head: string,
  selectedFrames: readonly NormalizedStackFrame[],
): GroupingComponents {
  const components: string[] = [head];
  const previousComponents: string[] = [head];
  let hasLegacyAppPrefix = false;
  for (const frame of selectedFrames) {
    const location = normalizeFrameLocation(
      frame.module ?? frame.filename ?? frame.absPath,
    );
    const fnName = normalizeFunctionName(frame.function);
    components.push(`${location}:${fnName}`);
    const legacyLocation = location.startsWith("packages/")
      ? `/app/${location}`
      : location;
    if (legacyLocation !== location) hasLegacyAppPrefix = true;
    previousComponents.push(`${legacyLocation}:${fnName}`);
  }
  return {
    current: components,
    previous: hasLegacyAppPrefix ? previousComponents : null,
  };
}

function prismaGrouping(
  event: NormalizedSentryEvent,
  head: string,
  bodySource: string,
  allFrames: readonly NormalizedStackFrame[],
): GroupingComponents | null {
  const prismaCode = event.tags["prismaCode"]?.trim() ?? "";
  const postgresCode = event.tags["postgresCode"]?.trim() ?? "";
  const hasPrismaFrame = allFrames.some((f) =>
    [f.filename, f.absPath, f.module].some(
      (loc) => loc !== null && PRISMA_RUNTIME_FRAME.test(loc),
    ),
  );
  const isPrisma =
    prismaCode !== "" ||
    postgresCode !== "" ||
    PRISMA_EXCEPTION_TYPE.test(head) ||
    hasPrismaFrame;
  if (!isPrisma) return null;
  return {
    current: [
      head,
      prismaCode === "" ? "" : `prisma:${prismaCode}`,
      postgresCode === "" ? "" : `pg:${postgresCode}`,
      eventOperation(event) ?? "",
      messagePattern(bodySource),
    ],
    previous: null,
  };
}

function computeDefaultComponents(
  event: NormalizedSentryEvent,
): GroupingComponents {
  const primary = event.exceptions.at(-1);
  const allFrames = event.exceptions.flatMap((exc) => exc.frames);
  const inAppFrames = allFrames.filter((frame) => frame.inApp);
  const trimmedType = primary?.type.trim() ?? "";
  const frameHead = trimmedType.length > 0 ? trimmedType : "Error";
  if (inAppFrames.length > 0) {
    return computeFrameComponents(frameHead, inAppFrames);
  }
  const primaryValue = primary?.value ?? "";
  const bodySource =
    primaryValue.trim().length > 0 ? primaryValue : (event.message ?? "");
  const head = trimmedType.length > 0 ? trimmedType : event.level;
  const prisma = prismaGrouping(event, head, bodySource, allFrames);
  if (prisma !== null) return prisma;
  if (allFrames.length > 0) return computeFrameComponents(frameHead, allFrames);
  return {
    current: [head, eventOperation(event) ?? "", messagePattern(bodySource)],
    previous:
      normalizeRetainedWorkerNames(bodySource) === bodySource
        ? [head, parameterizeMessage(bodySource)]
        : null,
  };
}

function hasCustomFingerprint(fingerprint: readonly string[]): boolean {
  if (fingerprint.length === 0) {
    return false;
  }
  if (
    fingerprint.length === 1 &&
    fingerprint[0] !== undefined &&
    DEFAULT_FINGERPRINT_TOKENS.has(fingerprint[0].trim())
  ) {
    return false;
  }
  return true;
}

function hashComponents(
  event: NormalizedSentryEvent,
  defaults: readonly string[],
): string {
  const components = hasCustomFingerprint(event.fingerprint)
    ? event.fingerprint.flatMap((item) =>
        DEFAULT_FINGERPRINT_TOKENS.has(item.trim())
          ? defaults
          : [normalizeRetainedWorkerNames(item)],
      )
    : defaults;
  return createHash("sha256")
    .update(components.join("\0"), "utf8")
    .digest("hex");
}

export type EventFingerprints = {
  readonly fingerprint: string;
  /**
   * The hash that grouped this event before events without a stack were grouped
   * by operation and message pattern. An issue that owns it keeps the event, so
   * the change neither splits nor duplicates issues that already exist.
   */
  readonly previousFingerprint: string | null;
};

export function computeFingerprints(
  event: NormalizedSentryEvent,
): EventFingerprints {
  const { current, previous } = computeDefaultComponents(event);
  const fingerprint = hashComponents(event, current);
  const before =
    previous === null ? fingerprint : hashComponents(event, previous);
  return {
    fingerprint,
    previousFingerprint: before === fingerprint ? null : before,
  };
}

export function extractIssueSummary(
  event: NormalizedSentryEvent,
): IssueSummary {
  const transaction = normalizeRetainedWorkerNames(event.transaction);
  const primary = event.exceptions.at(-1);
  if (primary !== undefined) {
    const type = primary.type.trim().length > 0 ? primary.type.trim() : "Error";
    return {
      type,
      value: normalizeRetainedWorkerNames(primary.value),
      transaction,
      level: event.level,
    };
  }
  if (event.message !== null && event.message.trim().length > 0) {
    return {
      type: "Message",
      value: normalizeRetainedWorkerNames(event.message),
      transaction,
      level: event.level,
    };
  }
  return {
    type: "Error",
    value: "<unlabeled event>",
    transaction,
    level: event.level,
  };
}
