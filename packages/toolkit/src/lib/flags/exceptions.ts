import {
  DEFAULT_OFF_EXCEPTION_STATUSES,
  isAlertingException,
  type DefaultOffExceptionStatus,
} from "@shepherdjerred/feature-flags/exception-status.ts";
import type { FlagsExceptionsResponse } from "@shepherdjerred/feature-flags/flags-wire.ts";

const EXCEPTIONS_TSV_HEADER = [
  "deployment",
  "key",
  "status",
  "liveState",
  "betaState",
  "issue",
  "reviewBy",
  "whereToTest/reason",
].join("\t");

type ExceptionItem = FlagsExceptionsResponse["items"][number];

function parseExceptionStatus(value: string): DefaultOffExceptionStatus {
  const matched = DEFAULT_OFF_EXCEPTION_STATUSES.find(
    (status) => status === value,
  );
  if (matched === undefined) {
    throw new Error(
      `invalid --status ${JSON.stringify(value)}; expected one of: ${DEFAULT_OFF_EXCEPTION_STATUSES.join(", ")}`,
    );
  }
  return matched;
}

function utcDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function sanitizeTsvCell(value: string): string {
  return value.replaceAll(/[\t\r\n]+/gu, " ").trim();
}

function matchesExceptionFilter(
  item: ExceptionItem,
  filter: {
    readonly status: DefaultOffExceptionStatus | undefined;
    readonly deployment: string | undefined;
    readonly overdue: boolean;
    readonly todayUtcIso: string;
  },
): boolean {
  if (filter.status !== undefined && item.exception.status !== filter.status) {
    return false;
  }
  if (
    filter.deployment !== undefined &&
    item.deployment !== filter.deployment
  ) {
    return false;
  }
  if (!filter.overdue) return true;
  return (
    isAlertingException(item.exception) &&
    item.exception.reviewBy !== undefined &&
    item.exception.reviewBy < filter.todayUtcIso
  );
}

function formatExceptionRow(item: ExceptionItem): string {
  return [
    item.deployment,
    item.key,
    item.exception.status,
    item.liveState,
    item.betaState ?? "-",
    item.exception.issue ?? "-",
    item.exception.reviewBy ?? "-",
    sanitizeTsvCell(item.exception.whereToTest ?? item.exception.reason),
  ].join("\t");
}

export type ExceptionsCommandInput = {
  readonly query: () => Promise<FlagsExceptionsResponse>;
  readonly stdout: (line: string) => void;
  readonly printUsage: () => void;
  readonly validateDeployment: (id: string) => string;
  readonly rest: readonly string[];
  readonly json: boolean;
  readonly status?: string | undefined;
  readonly deployment?: string | undefined;
  readonly overdue?: boolean | undefined;
  readonly now?: (() => Date) | undefined;
  readonly defaultToProductReview: boolean;
};

export async function runFlagsExceptions(
  input: ExceptionsCommandInput,
): Promise<number> {
  if (input.rest.length > 0) {
    input.printUsage();
    return 1;
  }
  const overdue = input.overdue ?? false;
  let status: DefaultOffExceptionStatus | undefined;
  if (input.status !== undefined) {
    status = parseExceptionStatus(input.status);
  } else if (!overdue && input.defaultToProductReview) {
    status = "product_review";
  }
  const deployment =
    input.deployment === undefined
      ? undefined
      : input.validateDeployment(input.deployment);
  const todayUtcIso = utcDateIso((input.now ?? (() => new Date()))());
  const report = await input.query();
  const items = report.items.filter((item) =>
    matchesExceptionFilter(item, { status, deployment, overdue, todayUtcIso }),
  );
  if (input.json) {
    input.stdout(JSON.stringify({ items }));
    return 0;
  }
  if (items.length === 0) {
    input.stdout("no matching exceptions");
    return 0;
  }
  input.stdout(EXCEPTIONS_TSV_HEADER);
  for (const item of items) {
    input.stdout(formatExceptionRow(item));
  }
  return 0;
}
