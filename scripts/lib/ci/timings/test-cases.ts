import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { z } from "zod";
import {
  IngestTestCaseSchema,
  type ExecutionStatus,
  type IngestTestCase,
  type RunnerKind,
} from "../../../../packages/test-engine/src/shared/ingest-schema.ts";
import { reportFiles } from "./test-timings.ts";

/**
 * Per-test-case extraction from the JUnit reports CI steps write under
 * `.ci-reports/junit/<workspace>/<step>.xml`.
 *
 * Security & size bounds:
 * - Only `<testsuite>` / `<testcase>` attributes and `<failure>` / `<error>` /
 *   `<skipped>` elements are inspected. `<system-out>` and `<system-err>` are
 *   never read so noisy or sensitive logs cannot leak into Test Engine.
 * - `failureMessage` is sanitized and truncated to 500 characters.
 * - Malformed or oversized reports are skipped rather than failing collection.
 */
const MAX_TEST_CASES = 100_000;
const MAX_REPORT_BYTES = 20 * 1024 * 1024;
export const MAX_FAILURE_MESSAGE_LENGTH = 500;
const JUNIT_ROOT = path.join(".ci-reports", "junit");

const ReportPathSchema = z
  .string()
  .regex(/^[\w@./:#+ -]+\.xml$/u)
  .max(300)
  .refine(
    (value) =>
      !path.isAbsolute(value) &&
      !value.split("/").some((segment) => segment === ".." || segment === ""),
  );

const XmlValueSchema = z.json();
type XmlValue = z.infer<typeof XmlValueSchema>;
const XmlObjectSchema = z.record(z.string(), XmlValueSchema);
type XmlObject = z.infer<typeof XmlObjectSchema>;

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
});

function asXmlObject(value: XmlValue | undefined): XmlObject | undefined {
  const parsed = XmlObjectSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function asArray(value: XmlValue | undefined): XmlValue[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function stringAttr(node: XmlObject, key: string): string | undefined {
  const value = node[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseDurationMs(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const seconds = Number(raw);
  return !Number.isFinite(seconds) || seconds < 0
    ? 0
    : Math.round(seconds * 1000);
}

function parseNonNegativeInt(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

const RUNNER_PREFIXES: readonly (readonly [string, RunnerKind])[] = [
  ["vitest-browser", "vitest-browser"],
  ["playwright", "playwright"],
  ["vitest", "vitest"],
  ["go", "go"],
  ["pms-runner", "go"],
  ["cargo", "cargo"],
  ["dotnet", "dotnet"],
  ["pytest", "pytest"],
  ["capture-addon", "pytest"],
  ["livemap", "pytest"],
  ["swift", "swift"],
  ["gradle", "junit"],
];

/**
 * Infers the normalized Test Engine runner from a JUnit report path such as
 * `shepherdjerred__test-engine/vitest-1.xml` or `site/playwright.xml`.
 */
export function inferRunner(reportPath: string): RunnerKind {
  const base = path.basename(reportPath, ".xml").toLowerCase();
  for (const [prefix, runner] of RUNNER_PREFIXES) {
    if (base === prefix || base.startsWith(`${prefix}-`)) {
      return runner;
    }
  }
  if (base.endsWith("-python")) {
    return "pytest";
  }
  return "junit";
}

function splitNamespaced(value: string | undefined): {
  readonly workspace?: string;
  readonly rest?: string;
} {
  if (value === undefined) return {};
  const separator = value.indexOf("::");
  if (separator <= 0) return { rest: value };
  const workspace = value.slice(0, separator).trim();
  const rest = value.slice(separator + 2).trim();
  return {
    ...(workspace.length > 0 ? { workspace } : {}),
    ...(rest.length > 0 ? { rest } : {}),
  };
}

function looksLikeFilePath(candidate: string): boolean {
  return (
    candidate.includes("/") &&
    /\.(?:[cm]?[jt]sx?|py|go|rs|cs|java|kt|swift)$/u.test(candidate)
  );
}

function stripControlChars(raw: string): string {
  return Array.from(raw, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    const isControl =
      (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
    return isControl ? " " : ch;
  }).join("");
}

export function sanitizeFailureMessage(raw: string): string {
  const normalized = stripControlChars(raw).replaceAll(/\r\n?/gu, "\n").trim();
  return normalized.length <= MAX_FAILURE_MESSAGE_LENGTH
    ? normalized
    : `${normalized.slice(0, MAX_FAILURE_MESSAGE_LENGTH - 3)}...`;
}

type FailureDetail = {
  readonly kind?: string;
  readonly message?: string;
};

function extractFailureDetail(node: XmlValue | undefined): FailureDetail {
  if (node === undefined) return {};
  const first = Array.isArray(node) ? node[0] : node;
  if (typeof first === "string") {
    const sanitized = sanitizeFailureMessage(first);
    return sanitized.length > 0 ? { message: sanitized } : {};
  }
  const obj = asXmlObject(first);
  if (obj === undefined) return {};
  const kind = stringAttr(obj, "@_type");
  const rawMessage = stringAttr(obj, "@_message") ?? stringAttr(obj, "#text");
  const message =
    rawMessage === undefined ? undefined : sanitizeFailureMessage(rawMessage);
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(message !== undefined && message.length > 0 ? { message } : {}),
  };
}

function readRetryProperty(node: XmlObject): number {
  const attrRetries =
    parseNonNegativeInt(stringAttr(node, "@_retries")) ||
    parseNonNegativeInt(stringAttr(node, "@_retry"));
  if (attrRetries > 0) return attrRetries;

  const properties = asXmlObject(node["properties"]);
  if (properties === undefined) return 0;
  for (const prop of asArray(properties["property"])) {
    const propObj = asXmlObject(prop);
    if (propObj === undefined) continue;
    const name = stringAttr(propObj, "@_name")?.toLowerCase();
    if (name === "retry" || name === "retries") {
      const value = parseNonNegativeInt(stringAttr(propObj, "@_value"));
      if (value > 0) return value;
    }
  }
  return 0;
}

type RawAttempt = {
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
  readonly filePath?: string;
  readonly runner: RunnerKind;
  readonly status: ExecutionStatus;
  readonly durationMs: number;
  readonly retries: number;
  readonly failureKind?: string;
  readonly failureMessage?: string;
};

function classifyAttemptOutcome(
  element: XmlObject,
  explicitRetries: number,
): {
  readonly status: ExecutionStatus;
  readonly retries: number;
  readonly failureDetail: FailureDetail;
} {
  if (element["failure"] !== undefined || element["error"] !== undefined) {
    return {
      status: "failed",
      retries: explicitRetries,
      failureDetail: extractFailureDetail(
        element["failure"] ?? element["error"],
      ),
    };
  }
  const flakyNode = element["flakyFailure"] ?? element["flakyError"];
  if (
    flakyNode !== undefined ||
    stringAttr(element, "@_status")?.toLowerCase() === "flaky"
  ) {
    const flakyCount =
      asArray(element["flakyFailure"]).length +
      asArray(element["flakyError"]).length;
    return {
      status: "flaky",
      retries: explicitRetries > 0 ? explicitRetries : flakyCount,
      failureDetail: extractFailureDetail(flakyNode),
    };
  }
  if (element["skipped"] !== undefined) {
    return { status: "skipped", retries: explicitRetries, failureDetail: {} };
  }
  return {
    status: explicitRetries > 0 ? "flaky" : "passed",
    retries: explicitRetries,
    failureDetail: {},
  };
}

function inferCaseFilePath(
  explicitFile: string | undefined,
  suiteName: string,
  classRest: string | undefined,
): string | undefined {
  if (explicitFile !== undefined) return explicitFile;
  if (looksLikeFilePath(suiteName)) return suiteName;
  return classRest !== undefined && looksLikeFilePath(classRest)
    ? classRest
    : undefined;
}

type SuiteContext = {
  readonly reportWorkspace: string;
  readonly suiteWorkspace?: string;
  readonly suiteName: string;
  readonly suiteFile?: string;
  readonly runner: RunnerKind;
};

function parseTestCaseElement(
  element: XmlObject,
  context: SuiteContext,
): RawAttempt | undefined {
  const caseName = stringAttr(element, "@_name");
  if (caseName === undefined) return undefined;

  const classParts = splitNamespaced(stringAttr(element, "@_classname"));
  const workspace =
    classParts.workspace ?? context.suiteWorkspace ?? context.reportWorkspace;
  const suiteName =
    context.suiteName.length > 0
      ? context.suiteName
      : (classParts.rest ?? context.reportWorkspace);
  const filePath = inferCaseFilePath(
    stringAttr(element, "@_file") ?? context.suiteFile,
    suiteName,
    classParts.rest,
  );
  const outcome = classifyAttemptOutcome(element, readRetryProperty(element));

  return {
    workspace,
    suiteName,
    caseName,
    ...(filePath === undefined ? {} : { filePath }),
    runner: context.runner,
    status: outcome.status,
    durationMs: parseDurationMs(stringAttr(element, "@_time")),
    retries: outcome.retries,
    ...(outcome.failureDetail.kind === undefined
      ? {}
      : { failureKind: outcome.failureDetail.kind }),
    ...(outcome.failureDetail.message === undefined
      ? {}
      : { failureMessage: outcome.failureDetail.message }),
  };
}

type ReportContext = {
  readonly reportWorkspace: string;
  readonly stepName: string;
  readonly runner: RunnerKind;
};

function collectSuiteAttempts(
  suite: XmlObject,
  context: ReportContext,
  into: RawAttempt[],
): void {
  const suiteParts = splitNamespaced(stringAttr(suite, "@_name"));
  const suiteFile = stringAttr(suite, "@_file");
  const suiteContext: SuiteContext = {
    reportWorkspace: context.reportWorkspace,
    ...(suiteParts.workspace === undefined
      ? {}
      : { suiteWorkspace: suiteParts.workspace }),
    suiteName: suiteParts.rest ?? context.stepName,
    ...(suiteFile === undefined ? {} : { suiteFile }),
    runner: context.runner,
  };

  for (const tc of asArray(suite["testcase"])) {
    const tcObj = asXmlObject(tc);
    if (tcObj === undefined) continue;
    const attempt = parseTestCaseElement(tcObj, suiteContext);
    if (attempt !== undefined) into.push(attempt);
  }

  // Recurse into nested `<testsuite>` elements only; never descend into
  // `<system-out>`, `<system-err>`, or `<testcase>` children.
  if (suite["testsuite"] !== undefined) {
    collectAttemptsFromNode({ testsuite: suite["testsuite"] }, context, into);
  }
}

function collectAttemptsFromNode(
  value: XmlValue,
  context: ReportContext,
  into: RawAttempt[],
): void {
  if (Array.isArray(value)) {
    for (const child of value) collectAttemptsFromNode(child, context, into);
    return;
  }
  const obj = asXmlObject(value);
  if (obj === undefined) return;

  if (obj["testsuites"] !== undefined) {
    collectAttemptsFromNode(obj["testsuites"], context, into);
  }
  for (const suite of asArray(obj["testsuite"])) {
    const suiteObj = asXmlObject(suite);
    if (suiteObj !== undefined) collectSuiteAttempts(suiteObj, context, into);
  }
}

function resolveGroupStatus(group: readonly RawAttempt[]): ExecutionStatus {
  const hasFailed = group.some((item) => item.status === "failed");
  const hasPassed = group.some((item) => item.status === "passed");
  const hasFlaky = group.some((item) => item.status === "flaky");
  if (hasFlaky || (hasFailed && hasPassed)) return "flaky";
  if (hasFailed) return "failed";
  return group.every((item) => item.status === "skipped")
    ? "skipped"
    : "passed";
}

function mergeGroup(group: readonly RawAttempt[]): IngestTestCase | undefined {
  const first = group[0];
  if (first === undefined) return undefined;
  if (group.length === 1) {
    const parsed = IngestTestCaseSchema.safeParse(first);
    return parsed.success ? parsed.data : undefined;
  }

  const durationMs = group.reduce((sum, item) => sum + item.durationMs, 0);
  const maxRetries = group.reduce(
    (max, item) => Math.max(max, item.retries),
    0,
  );
  const lastFailure = [...group]
    .reverse()
    .find(
      (item) =>
        item.failureMessage !== undefined || item.failureKind !== undefined,
    );
  const filePath = group.find((item) => item.filePath !== undefined)?.filePath;

  const parsed = IngestTestCaseSchema.safeParse({
    workspace: first.workspace,
    suiteName: first.suiteName,
    caseName: first.caseName,
    ...(filePath === undefined ? {} : { filePath }),
    runner: first.runner,
    status: resolveGroupStatus(group),
    durationMs,
    retries: Math.max(group.length - 1, maxRetries),
    ...(lastFailure?.failureKind === undefined
      ? {}
      : { failureKind: lastFailure.failureKind }),
    ...(lastFailure?.failureMessage === undefined
      ? {}
      : { failureMessage: lastFailure.failureMessage }),
  });
  return parsed.success ? parsed.data : undefined;
}

function mergeAttempts(attempts: readonly RawAttempt[]): IngestTestCase[] {
  const grouped = new Map<string, RawAttempt[]>();
  const order: string[] = [];

  for (const attempt of attempts) {
    const key = `${attempt.workspace}\0${attempt.suiteName}\0${attempt.caseName}`;
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, [attempt]);
      order.push(key);
    } else {
      existing.push(attempt);
    }
  }

  const results: IngestTestCase[] = [];
  for (const key of order) {
    const group = grouped.get(key);
    const merged = group === undefined ? undefined : mergeGroup(group);
    if (merged !== undefined) results.push(merged);
  }
  return results;
}

export function parseTestCases(
  reportPath: string,
  xml: string,
): IngestTestCase[] {
  let parsed: XmlValue;
  try {
    parsed = XmlValueSchema.parse(parser.parse(xml));
  } catch {
    return [];
  }
  const attempts: RawAttempt[] = [];
  collectAttemptsFromNode(
    parsed,
    {
      reportWorkspace: reportPath.split("/")[0] ?? "unknown",
      stepName: path.basename(reportPath, ".xml"),
      runner: inferRunner(reportPath),
    },
    attempts,
  );
  return mergeAttempts(attempts);
}

export async function collectTestCases(root: string): Promise<{
  readonly testCases: IngestTestCase[];
  readonly reportPaths: string[];
}> {
  const junitRoot = path.join(root, JUNIT_ROOT);
  const testCases: IngestTestCase[] = [];
  const validReports: string[] = [];

  for (const report of await reportFiles(junitRoot)) {
    if (!ReportPathSchema.safeParse(report).success) continue;
    const file = Bun.file(path.join(junitRoot, report));
    if (file.size > MAX_REPORT_BYTES) continue;
    let xml: string;
    try {
      xml = await file.text();
    } catch {
      continue;
    }
    validReports.push(report);
    if (testCases.length >= MAX_TEST_CASES) continue;
    testCases.push(
      ...parseTestCases(report, xml).slice(
        0,
        MAX_TEST_CASES - testCases.length,
      ),
    );
  }

  return { testCases, reportPaths: validReports };
}
