import ts from "typescript";
import { msToNumber } from "@temporalio/common/time";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";
import {
  loadSourceFile,
  resolveExportedSymbol,
  type ResolverContext,
} from "./check-temporal-reliability-resolver.ts";

export type ScheduleTimeoutViolation = {
  readonly file: string;
  readonly line: number;
  readonly rule: "schedule-activity-timeout-exceeds-workflow";
  readonly detail: string;
};

type ActivityProxyTimeout = {
  readonly names: readonly string[];
  readonly timeoutRaw: string | number;
  readonly timeoutMs: number;
  readonly line: number;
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

function extractDurationLiteral(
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

function enclosingProxyNames(call: ts.CallExpression): string[] {
  let current: ts.Node = call.parent;
  while (
    !ts.isSourceFile(current) &&
    !ts.isVariableDeclaration(current) &&
    !ts.isFunctionDeclaration(current)
  ) {
    current = current.parent;
  }
  if (!ts.isVariableDeclaration(current)) return [];
  if (ts.isIdentifier(current.name)) return [current.name.text];
  if (ts.isObjectBindingPattern(current.name)) {
    return current.name.elements.flatMap((el) =>
      ts.isIdentifier(el.name) ? [el.name.text] : [],
    );
  }
  return [];
}

function extractProxyTimeoutFromCall(
  call: ts.CallExpression,
  sf: ts.SourceFile,
): ActivityProxyTimeout | undefined {
  if (
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== "proxyActivities"
  ) {
    return undefined;
  }
  const options = call.arguments[0];
  if (options === undefined || !ts.isObjectLiteralExpression(options)) {
    return undefined;
  }
  for (const entry of options.properties) {
    if (
      !ts.isPropertyAssignment(entry) ||
      !ts.isIdentifier(entry.name) ||
      entry.name.text !== "startToCloseTimeout"
    ) {
      continue;
    }
    const duration = extractDurationLiteral(entry.initializer);
    if (duration === undefined) return undefined;
    return {
      names: enclosingProxyNames(call),
      timeoutRaw: duration.raw,
      timeoutMs: duration.ms,
      line: sf.getLineAndCharacterOfPosition(entry.getStart(sf)).line + 1,
    };
  }
  return undefined;
}

function extractActivityProxyTimeouts(
  sf: ts.SourceFile,
): ActivityProxyTimeout[] {
  const proxies: ActivityProxyTimeout[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const timeout = extractProxyTimeoutFromCall(node, sf);
      if (timeout !== undefined) proxies.push(timeout);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return proxies;
}

function addTopLevelFunctions(
  stmt: ts.Statement,
  functions: Map<string, ts.Node>,
): void {
  if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined) {
    functions.set(stmt.name.text, stmt);
    return;
  }
  if (!ts.isVariableStatement(stmt)) return;
  for (const decl of stmt.declarationList.declarations) {
    if (
      ts.isIdentifier(decl.name) &&
      decl.initializer !== undefined &&
      (ts.isArrowFunction(decl.initializer) ||
        ts.isFunctionExpression(decl.initializer))
    ) {
      functions.set(decl.name.text, decl.initializer);
    }
  }
}

function isDeclarationOrPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isBindingElement(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyAccessExpression(parent)) &&
    parent.name === node
  );
}

function collectUsedIdentifiersInWorkflow(
  sf: ts.SourceFile,
  symbol: string,
): { hasFunction: boolean; used: Set<string> } {
  const functions = new Map<string, ts.Node>();
  for (const stmt of sf.statements) addTopLevelFunctions(stmt, functions);
  const visited = new Set<string>();
  const used = new Set<string>();
  const walkFunction = (name: string): void => {
    if (visited.has(name)) return;
    visited.add(name);
    const fn = functions.get(name);
    if (fn === undefined) return;
    const walk = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && !isDeclarationOrPropertyName(node)) {
        used.add(node.text);
        if (functions.has(node.text)) walkFunction(node.text);
      }
      ts.forEachChild(node, walk);
    };
    walk(fn);
  };
  walkFunction(symbol);
  return { hasFunction: functions.has(symbol), used };
}

async function checkScheduleTimeout(
  schedule: Pick<
    ScheduleDefinition,
    "id" | "workflowType" | "workflowExecutionTimeout"
  >,
  workflowsIndexFile: string,
  ctx: ResolverContext,
): Promise<ScheduleTimeoutViolation[]> {
  if (schedule.workflowExecutionTimeout === undefined) return [];
  const workflowTimeoutMs = msToNumber(schedule.workflowExecutionTimeout);
  const target = await resolveExportedSymbol(
    { file: workflowsIndexFile, symbol: schedule.workflowType },
    ctx,
  );
  if (target === undefined) return [];
  const sf = await loadSourceFile(target.file, ctx.sourceCache);
  if (sf === undefined) return [];
  const { hasFunction, used } = collectUsedIdentifiersInWorkflow(
    sf,
    target.symbol,
  );
  const violations: ScheduleTimeoutViolation[] = [];
  for (const proxy of extractActivityProxyTimeouts(sf)) {
    const referenced =
      !hasFunction ||
      proxy.names.length === 0 ||
      proxy.names.some((name) => used.has(name));
    if (referenced && proxy.timeoutMs > workflowTimeoutMs) {
      violations.push({
        file: target.file,
        line: proxy.line,
        rule: "schedule-activity-timeout-exceeds-workflow",
        detail: `schedule "${schedule.id}" (${schedule.workflowType}) has workflowExecutionTimeout=${String(schedule.workflowExecutionTimeout)} (${String(workflowTimeoutMs)}ms) < activity proxy startToCloseTimeout=${String(proxy.timeoutRaw)} (${String(proxy.timeoutMs)}ms)`,
      });
    }
  }
  return violations;
}

export async function findScheduleTimeoutViolations(input: {
  schedules: readonly Pick<
    ScheduleDefinition,
    "id" | "workflowType" | "workflowExecutionTimeout"
  >[];
  workflowsIndexFile: string;
  workflowsRoot: string;
  allowlistedWorkflowTypes?: ReadonlySet<string>;
}): Promise<ScheduleTimeoutViolation[]> {
  const ctx: ResolverContext = {
    workflowsRoot: input.workflowsRoot,
    sourceCache: new Map<string, ts.SourceFile>(),
  };
  const allowlist = input.allowlistedWorkflowTypes ?? new Set<string>();
  const violations: ScheduleTimeoutViolation[] = [];
  for (const schedule of input.schedules) {
    if (allowlist.has(schedule.workflowType)) continue;
    violations.push(
      ...(await checkScheduleTimeout(schedule, input.workflowsIndexFile, ctx)),
    );
  }
  return violations;
}
