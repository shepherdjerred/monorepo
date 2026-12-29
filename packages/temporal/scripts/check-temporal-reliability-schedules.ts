import path from "node:path";
import ts from "typescript";
import { msToNumber } from "@temporalio/common/time";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";
import {
  loadSourceFile,
  resolveExportedSymbol,
  type ResolverContext,
} from "./check-temporal-reliability-resolver.ts";
import {
  durationOptionMs,
  expressionHasBoundedRetry,
  extractDurationLiteral,
  flattenObjectProperties,
  resolveIdentifierObject,
  retryBackoffMs,
  type SourceRef,
} from "./check-temporal-reliability-retries.ts";

const HEARTBEAT_REQUIRED_MIN_MS = 5 * 60_000;
const EXEMPT_WORKFLOW_RE =
  /\.test\.ts$|test-support\.ts|(?:^|\/)(?:testing|replay-fixtures|fixtures)\//u;

export type ProxyReliabilityViolation = {
  readonly file: string;
  readonly line: number;
  readonly rule: "proxy-missing-heartbeat-timeout" | "proxy-unbounded-retry";
  readonly detail: string;
};

export type ScheduleTimeoutViolation = {
  readonly file: string;
  readonly line: number;
  readonly rule:
    | "schedule-activity-timeout-exceeds-workflow"
    | "schedule-retry-budget-exceeds-deadline";
  readonly detail: string;
};

type ActivityProxyTimeout = {
  readonly names: readonly string[];
  readonly timeoutRaw: string | number;
  readonly timeoutMs: number;
  readonly line: number;
  readonly options: ts.ObjectLiteralExpression;
};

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
      options,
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
    if (!referenced) continue;
    if (proxy.timeoutMs > workflowTimeoutMs) {
      violations.push({
        file: target.file,
        line: proxy.line,
        rule: "schedule-activity-timeout-exceeds-workflow",
        detail: `schedule "${schedule.id}" (${schedule.workflowType}) has workflowExecutionTimeout=${String(schedule.workflowExecutionTimeout)} (${String(workflowTimeoutMs)}ms) < activity proxy startToCloseTimeout=${String(proxy.timeoutRaw)} (${String(proxy.timeoutMs)}ms)`,
      });
    }
    const backoffMs = await retryBackoffMs(proxy.options, target.file, sf, ctx);
    const deadlineMs = Math.min(
      workflowTimeoutMs,
      durationOptionMs(proxy.options, "scheduleToCloseTimeout") ??
        workflowTimeoutMs,
    );
    if (backoffMs !== undefined && backoffMs >= deadlineMs) {
      violations.push({
        file: target.file,
        line: proxy.line,
        rule: "schedule-retry-budget-exceeds-deadline",
        detail: `schedule "${schedule.id}" (${schedule.workflowType}) has an activity proxy whose retries wait ${String(backoffMs)}ms, which cannot fit its ${String(deadlineMs)}ms deadline (the shorter of workflowExecutionTimeout and scheduleToCloseTimeout)`,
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

async function checkProxyCall(
  call: ts.CallExpression,
  ref: SourceRef,
  ctx: ResolverContext,
): Promise<ProxyReliabilityViolation[]> {
  const options = call.arguments[0];
  if (options === undefined) return [];
  const resolved = ts.isObjectLiteralExpression(options)
    ? { obj: options, ...ref }
    : ts.isIdentifier(options)
      ? await resolveIdentifierObject(options, ref, ctx)
      : undefined;
  if (resolved === undefined) return [];
  const line =
    ref.sf.getLineAndCharacterOfPosition(call.getStart(ref.sf)).line + 1;
  const props = await flattenObjectProperties(resolved.obj, resolved, ctx);
  const violations: ProxyReliabilityViolation[] = [];
  const stc = props.get("startToCloseTimeout");
  const stcDuration =
    stc === undefined ? undefined : extractDurationLiteral(stc.expr);
  if (
    stcDuration !== undefined &&
    stcDuration.ms >= HEARTBEAT_REQUIRED_MIN_MS &&
    !props.has("heartbeatTimeout")
  ) {
    violations.push({
      file: ref.file,
      line,
      rule: "proxy-missing-heartbeat-timeout",
      detail: `proxyActivities() with startToCloseTimeout=${String(stcDuration.raw)} (>= 5 minutes) must declare heartbeatTimeout`,
    });
  }
  const retryProp = props.get("retry");
  const bounded =
    retryProp !== undefined &&
    (await expressionHasBoundedRetry(retryProp, ctx));
  if (!bounded && !props.has("scheduleToCloseTimeout")) {
    violations.push({
      file: ref.file,
      line,
      rule: "proxy-unbounded-retry",
      detail:
        "proxyActivities() must bound retries with retry.maximumAttempts > 0 or scheduleToCloseTimeout",
    });
  }
  return violations;
}

export async function findWorkflowProxyViolations(
  workflowsRoot: string,
): Promise<ProxyReliabilityViolation[]> {
  const ctx: ResolverContext = {
    workflowsRoot,
    sourceCache: new Map<string, ts.SourceFile>(),
  };
  const violations: ProxyReliabilityViolation[] = [];
  const glob = new Bun.Glob("**/*.ts");
  for await (const relativePath of glob.scan({
    cwd: workflowsRoot,
    onlyFiles: true,
  })) {
    if (EXEMPT_WORKFLOW_RE.test(relativePath.replaceAll("\\", "/"))) continue;
    const file = path.join(workflowsRoot, relativePath);
    const sf = await loadSourceFile(file, ctx.sourceCache);
    if (sf === undefined) continue;
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "proxyActivities"
      ) {
        calls.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    for (const call of calls) {
      violations.push(...(await checkProxyCall(call, { file, sf }, ctx)));
    }
  }
  return violations;
}
