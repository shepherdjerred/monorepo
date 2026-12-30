import { fileURLToPath } from "node:url";
import ts from "typescript";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import {
  findScheduleTimeoutViolations,
  findWorkflowProxyViolations,
  type ProxyReliabilityViolation,
  type ScheduleTimeoutViolation,
} from "./check-temporal-reliability-schedules.ts";

const FORBIDDEN_ACTIVITY_CLIENT_EXPORTS = new Set([
  "createTemporalClient",
  "createTemporalReadClient",
  "createTemporalVisibilityClient",
]);

const SCHEDULE_TIMEOUT_ALLOWLIST: ReadonlySet<string> = new Set([
  // TODO(reliability-pr2): `deliveryDispatchWorkflow` still invokes `observation`
  // (startToCloseTimeout: 25m) under the 5m `delivery-dispatch` schedule timeout
  // until PR 2 splits the tick observation proxy timeout below 5m.
  "deliveryDispatchWorkflow",
]);

export type ActivityReliabilityViolation = {
  readonly file: string;
  readonly line: number;
  readonly rule: "activity-shared-temporal-client" | "unbounded-activity-fetch";
  readonly detail: string;
};

export type ReliabilityViolation =
  | ActivityReliabilityViolation
  | ProxyReliabilityViolation
  | ScheduleTimeoutViolation;

function isExemptActivityPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  return (
    normalized.endsWith(".test.ts") ||
    normalized.includes("test-support.ts") ||
    normalized.startsWith("testing/") ||
    normalized.includes("/testing/")
  );
}

function lineNumber(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isFetchCallee(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr) && expr.text === "fetch") return true;
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "globalThis" &&
    expr.name.text === "fetch"
  );
}

function isConnectionConnectCallee(
  expr: ts.Expression,
  temporalSdkNamespaces: ReadonlySet<string>,
): boolean {
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== "connect") {
    return false;
  }
  if (
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "Connection"
  ) {
    return true;
  }
  return (
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    temporalSdkNamespaces.has(expr.expression.expression.text) &&
    expr.expression.name.text === "Connection"
  );
}

function objectContainsSignal(obj: ts.ObjectLiteralExpression): boolean {
  for (const prop of obj.properties) {
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === "signal") {
      return true;
    }
    if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
      prop.name.text === "signal"
    ) {
      return true;
    }
    if (ts.isSpreadAssignment(prop) && spreadCarriesSignal(prop.expression)) {
      return true;
    }
  }
  return false;
}

function spreadCarriesSignal(expr: ts.Expression): boolean {
  const inner = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
  if (ts.isObjectLiteralExpression(inner)) {
    return objectContainsSignal(inner);
  }
  if (ts.isConditionalExpression(inner)) {
    return (
      spreadCarriesSignal(inner.whenTrue) &&
      spreadCarriesSignal(inner.whenFalse)
    );
  }
  return false;
}

function checkFetchCall(
  call: ts.CallExpression,
  file: string,
  sf: ts.SourceFile,
): ActivityReliabilityViolation | undefined {
  if (call.arguments.length < 2) {
    return {
      file,
      line: lineNumber(sf, call),
      rule: "unbounded-activity-fetch",
      detail:
        "fetch() called without RequestInit/signal; pass AbortSignal.timeout(...) or Activity cancellation signal",
    };
  }
  const initArg = call.arguments[1];
  if (
    initArg !== undefined &&
    ts.isObjectLiteralExpression(initArg) &&
    !objectContainsSignal(initArg)
  ) {
    return {
      file,
      line: lineNumber(sf, call),
      rule: "unbounded-activity-fetch",
      detail:
        "fetch() options object is missing `signal`; pass AbortSignal.timeout(...) or Activity cancellation signal",
    };
  }
  return undefined;
}

function collectClientNamespaceImports(sf: ts.SourceFile): {
  clientNamespaces: Set<string>;
  temporalSdkNamespaces: Set<string>;
} {
  const clientNamespaces = new Set<string>();
  const temporalSdkNamespaces = new Set<string>();
  for (const stmt of sf.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      continue;
    }
    const bindings = stmt.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamespaceImport(bindings)) continue;
    if (stmt.moduleSpecifier.text === "#client") {
      clientNamespaces.add(bindings.name.text);
    } else if (stmt.moduleSpecifier.text === "@temporalio/client") {
      temporalSdkNamespaces.add(bindings.name.text);
    }
  }
  return { clientNamespaces, temporalSdkNamespaces };
}

function checkCallExpression(
  node: ts.CallExpression,
  file: string,
  sf: ts.SourceFile,
  temporalSdkNamespaces: ReadonlySet<string>,
): ActivityReliabilityViolation | undefined {
  if (isConnectionConnectCallee(node.expression, temporalSdkNamespaces)) {
    return {
      file,
      line: lineNumber(sf, node),
      rule: "activity-shared-temporal-client",
      detail:
        "Activity calls Connection.connect(); use withBoundedTemporalClient or withBoundedTemporalReadClient instead",
    };
  }
  if (
    ts.isIdentifier(node.expression) &&
    FORBIDDEN_ACTIVITY_CLIENT_EXPORTS.has(node.expression.text)
  ) {
    return {
      file,
      line: lineNumber(sf, node),
      rule: "activity-shared-temporal-client",
      detail: `Activity calls ${node.expression.text}(); use withBoundedTemporalClient or withBoundedTemporalReadClient instead`,
    };
  }
  if (isFetchCallee(node.expression)) {
    return checkFetchCall(node, file, sf);
  }
  return undefined;
}

function checkActivitySource(
  file: string,
  source: string,
): ActivityReliabilityViolation[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const { clientNamespaces, temporalSdkNamespaces } =
    collectClientNamespaceImports(sf);
  const violations: ActivityReliabilityViolation[] = [];

  const visit = (node: ts.Node): void => {
    if (
      ts.isImportSpecifier(node) &&
      FORBIDDEN_ACTIVITY_CLIENT_EXPORTS.has(
        (node.propertyName ?? node.name).text,
      )
    ) {
      const name = (node.propertyName ?? node.name).text;
      violations.push({
        file,
        line: lineNumber(sf, node),
        rule: "activity-shared-temporal-client",
        detail: `Activity imports ${name}; use withBoundedTemporalClient or withBoundedTemporalReadClient instead`,
      });
    } else if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      clientNamespaces.has(node.expression.text) &&
      FORBIDDEN_ACTIVITY_CLIENT_EXPORTS.has(node.name.text)
    ) {
      violations.push({
        file,
        line: lineNumber(sf, node),
        rule: "activity-shared-temporal-client",
        detail: `Activity accesses ${node.expression.text}.${node.name.text}; use withBoundedTemporalClient or withBoundedTemporalReadClient instead`,
      });
    } else if (ts.isCallExpression(node)) {
      const callViolation = checkCallExpression(
        node,
        file,
        sf,
        temporalSdkNamespaces,
      );
      if (callViolation !== undefined) violations.push(callViolation);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

export async function findActivityReliabilityViolations(
  roots: readonly string[],
): Promise<ActivityReliabilityViolation[]> {
  const violations: ActivityReliabilityViolation[] = [];
  for (const root of roots) {
    const glob = new Bun.Glob("**/*.ts");
    for await (const relativePath of glob.scan({
      cwd: root,
      onlyFiles: true,
    })) {
      if (isExemptActivityPath(relativePath)) continue;
      const file = `${root}/${relativePath}`;
      const source = await Bun.file(file).text();
      violations.push(...checkActivitySource(file, source));
    }
  }
  return violations;
}

async function main(): Promise<void> {
  const activitiesRoot = fileURLToPath(
    new URL("../src/activities", import.meta.url),
  );
  const workflowsRoot = fileURLToPath(
    new URL("../src/workflows", import.meta.url),
  );
  const workflowsIndexFile = `${workflowsRoot}/index.ts`;
  const [activityViolations, proxyViolations, scheduleViolations] =
    await Promise.all([
      findActivityReliabilityViolations([activitiesRoot]),
      findWorkflowProxyViolations(workflowsRoot),
      findScheduleTimeoutViolations({
        schedules: SCHEDULES,
        workflowsIndexFile,
        workflowsRoot,
        allowlistedWorkflowTypes: SCHEDULE_TIMEOUT_ALLOWLIST,
      }),
    ]);
  const violations: ReliabilityViolation[] = [
    ...activityViolations,
    ...proxyViolations,
    ...scheduleViolations,
  ];
  if (violations.length === 0) return;
  const details = violations
    .map(
      (violation) =>
        `${violation.rule}: ${violation.file}:${String(violation.line)} — ${violation.detail}`,
    )
    .join("\n");
  throw new Error(
    `Temporal reliability guard failed (${String(violations.length)} violation(s)):\n${details}`,
  );
}

if (import.meta.main) {
  await main();
}
