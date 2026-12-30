import ts from "typescript";
import {
  loadSourceFile,
  resolveReferencedExport,
  type ResolverContext,
} from "./check-temporal-reliability-resolver.ts";

export type SourceRef = {
  readonly file: string;
  readonly sf: ts.SourceFile;
};

export type ResolvedProperty = SourceRef & {
  readonly expr: ts.Expression;
};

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

function constInitializer(
  sf: ts.SourceFile,
  name: string,
): ts.Expression | undefined {
  const declaration = sf.statements
    .flatMap((stmt) =>
      ts.isVariableStatement(stmt) ? stmt.declarationList.declarations : [],
    )
    .find((decl) => ts.isIdentifier(decl.name) && decl.name.text === name);
  const value = declaration?.initializer;
  return value !== undefined && ts.isAsExpression(value)
    ? value.expression
    : value;
}

function constObjectLiteral(
  sf: ts.SourceFile,
  name: string,
): ts.ObjectLiteralExpression | undefined {
  const value = constInitializer(sf, name);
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

export async function resolveIdentifierObject(
  id: ts.Identifier,
  ref: SourceRef,
  ctx: ResolverContext,
): Promise<(SourceRef & { obj: ts.ObjectLiteralExpression }) | undefined> {
  const local = constObjectLiteral(ref.sf, id.text);
  if (local !== undefined) return { obj: local, file: ref.file, sf: ref.sf };
  const target = resolveReferencedExport(id, ref.file, ref.sf, ctx);
  if (target === undefined) return undefined;
  const source = await loadSourceFile(target.file, ctx.sourceCache);
  if (source === undefined) return undefined;
  const imported = constObjectLiteral(source, target.symbol);
  return imported === undefined
    ? undefined
    : { obj: imported, file: target.file, sf: source };
}

async function addObjectEntry(
  entry: ts.ObjectLiteralElementLike,
  ref: SourceRef,
  ctx: ResolverContext,
  state: { props: Map<string, ResolvedProperty>; depth: number },
): Promise<void> {
  if (ts.isSpreadAssignment(entry) && ts.isIdentifier(entry.expression)) {
    const spread = await resolveIdentifierObject(entry.expression, ref, ctx);
    if (spread === undefined) return;
    const nested = await flattenObjectProperties(
      spread.obj,
      spread,
      ctx,
      state.depth + 1,
    );
    for (const [key, value] of nested) state.props.set(key, value);
    return;
  }
  if (ts.isShorthandPropertyAssignment(entry)) {
    state.props.set(entry.name.text, {
      expr: entry.name,
      file: ref.file,
      sf: ref.sf,
    });
  } else if (
    ts.isPropertyAssignment(entry) &&
    (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name))
  ) {
    state.props.set(entry.name.text, {
      expr: entry.initializer,
      file: ref.file,
      sf: ref.sf,
    });
  }
}

export async function flattenObjectProperties(
  obj: ts.ObjectLiteralExpression,
  ref: SourceRef,
  ctx: ResolverContext,
  depth = 0,
): Promise<Map<string, ResolvedProperty>> {
  const props = new Map<string, ResolvedProperty>();
  if (depth > 4) return props;
  for (const entry of obj.properties) {
    await addObjectEntry(entry, ref, ctx, { props, depth });
  }
  return props;
}

function findLocalFunctionReturnExpr(
  sf: ts.SourceFile,
  name: string,
): ts.Expression | undefined {
  for (const stmt of sf.statements) {
    if (
      ts.isFunctionDeclaration(stmt) &&
      stmt.name?.text === name &&
      stmt.body?.statements.length === 1
    ) {
      const [only] = stmt.body.statements;
      if (only !== undefined && ts.isReturnStatement(only)) {
        return only.expression;
      }
    }
  }
  return undefined;
}

function constNumericLiteral(
  sf: ts.SourceFile,
  name: string,
): number | undefined {
  const value = constInitializer(sf, name);
  return value !== undefined && ts.isNumericLiteral(value)
    ? Number(value.text.replaceAll("_", ""))
    : undefined;
}

async function resolvePositiveAttempts(
  obj: ts.ObjectLiteralExpression,
  ref: SourceRef,
  ctx: ResolverContext,
): Promise<boolean> {
  const init = optionInitializer(obj, "maximumAttempts");
  if (init === undefined) return false;
  if (ts.isNumericLiteral(init)) {
    return Number(init.text.replaceAll("_", "")) > 0;
  }
  if (!ts.isIdentifier(init)) return false;
  const local = constNumericLiteral(ref.sf, init.text);
  if (local !== undefined) return local > 0;
  const target = resolveReferencedExport(init, ref.file, ref.sf, ctx);
  if (target === undefined) return false;
  const source = await loadSourceFile(target.file, ctx.sourceCache);
  const imported =
    source === undefined
      ? undefined
      : constNumericLiteral(source, target.symbol);
  return imported !== undefined && imported > 0;
}

export async function expressionHasBoundedRetry(
  prop: ResolvedProperty,
  ctx: ResolverContext,
  depth = 0,
): Promise<boolean> {
  if (depth > 4) return false;
  const { expr, file, sf } = prop;
  if (ts.isObjectLiteralExpression(expr)) {
    return await resolvePositiveAttempts(expr, { file, sf }, ctx);
  }
  if (ts.isIdentifier(expr)) {
    const resolved = await resolveIdentifierObject(expr, { file, sf }, ctx);
    if (resolved === undefined) return false;
    return await resolvePositiveAttempts(resolved.obj, resolved, ctx);
  }
  if (ts.isConditionalExpression(expr)) {
    return (
      (await expressionHasBoundedRetry(
        { expr: expr.whenTrue, file, sf },
        ctx,
        depth + 1,
      )) &&
      (await expressionHasBoundedRetry(
        { expr: expr.whenFalse, file, sf },
        ctx,
        depth + 1,
      ))
    );
  }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    const returned = findLocalFunctionReturnExpr(sf, expr.expression.text);
    if (returned !== undefined) {
      return await expressionHasBoundedRetry(
        { expr: returned, file, sf },
        ctx,
        depth + 1,
      );
    }
  }
  return false;
}
