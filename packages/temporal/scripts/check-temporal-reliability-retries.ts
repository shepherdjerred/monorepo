import ts from "typescript";
import {
  loadSourceFile,
  resolveReferencedExport,
  type ResolverContext,
} from "./check-temporal-reliability-resolver.ts";

const DURATION_UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  millisecond: 1,
  milliseconds: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
};

function parseDurationStringMs(raw: string): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]+)\s*$/iu.exec(raw);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  const unitMs = DURATION_UNIT_MS[match[2].toLowerCase()];
  if (unitMs === undefined) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value * unitMs : undefined;
}

export function extractDurationLiteral(
  expr: ts.Expression,
): { raw: string | number; ms: number } | undefined {
  if (ts.isStringLiteral(expr)) {
    const ms = parseDurationStringMs(expr.text);
    return ms === undefined ? undefined : { raw: expr.text, ms };
  }
  if (ts.isNumericLiteral(expr)) {
    const ms = Number(expr.text.replaceAll("_", ""));
    return Number.isFinite(ms) ? { raw: ms, ms } : undefined;
  }
  return undefined;
}

function optionInitializer(
  options: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined {
  for (const entry of options.properties) {
    if (
      ts.isPropertyAssignment(entry) &&
      ts.isIdentifier(entry.name) &&
      entry.name.text === name
    ) {
      return entry.initializer;
    }
  }
  return undefined;
}

export function durationOptionMs(
  options: ts.ObjectLiteralExpression,
  name: string,
): number | undefined {
  const initializer = optionInitializer(options, name);
  return initializer === undefined
    ? undefined
    : extractDurationLiteral(initializer)?.ms;
}

function numberOption(
  options: ts.ObjectLiteralExpression,
  name: string,
): number | undefined {
  const initializer = optionInitializer(options, name);
  return initializer !== undefined && ts.isNumericLiteral(initializer)
    ? Number(initializer.text)
    : undefined;
}

function constObjectLiteral(
  sf: ts.SourceFile,
  name: string,
): ts.ObjectLiteralExpression | undefined {
  const declaration = sf.statements
    .flatMap((stmt) =>
      ts.isVariableStatement(stmt) ? stmt.declarationList.declarations : [],
    )
    .find((decl) => ts.isIdentifier(decl.name) && decl.name.text === name);
  let value = declaration?.initializer;
  if (value !== undefined && ts.isAsExpression(value)) value = value.expression;
  return value !== undefined && ts.isObjectLiteralExpression(value)
    ? value
    : undefined;
}

/** The `retry` literal, written inline or as a const here or in one import. */
async function retryLiteral(
  options: ts.ObjectLiteralExpression,
  file: string,
  sf: ts.SourceFile,
  ctx: ResolverContext,
): Promise<ts.ObjectLiteralExpression | undefined> {
  const retry = optionInitializer(options, "retry");
  if (retry === undefined) return undefined;
  if (ts.isObjectLiteralExpression(retry)) return retry;
  if (!ts.isIdentifier(retry)) return undefined;
  const local = constObjectLiteral(sf, retry.text);
  if (local !== undefined) return local;
  const target = resolveReferencedExport(retry, file, sf, ctx);
  if (target === undefined) return undefined;
  const source = await loadSourceFile(target.file, ctx.sourceCache);
  return source === undefined
    ? undefined
    : constObjectLiteral(source, target.symbol);
}

/**
 * Total backoff a proxy's retry policy waits when every attempt fails at
 * once, using Temporal's defaults for omitted fields. Undefined when attempts
 * are unlimited or the policy is not a static literal.
 */
export async function retryBackoffMs(
  options: ts.ObjectLiteralExpression,
  file: string,
  sf: ts.SourceFile,
  ctx: ResolverContext,
): Promise<number | undefined> {
  const retry = await retryLiteral(options, file, sf, ctx);
  if (retry === undefined) return undefined;
  const attempts = numberOption(retry, "maximumAttempts");
  if (attempts === undefined || attempts === 0) return undefined;
  const initial = durationOptionMs(retry, "initialInterval") ?? 1000;
  const maximum = durationOptionMs(retry, "maximumInterval") ?? initial * 100;
  const coefficient = numberOption(retry, "backoffCoefficient") ?? 2;
  let total = 0;
  for (let retryIndex = 0; retryIndex < attempts - 1; retryIndex += 1) {
    total += Math.min(initial * coefficient ** retryIndex, maximum);
  }
  return total;
}
