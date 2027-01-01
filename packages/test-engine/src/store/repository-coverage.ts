import { percent } from "./repository.ts";
import {
  COVERAGE_SCOPE_ORDER,
  parseCoverageScope,
} from "@shepherdjerred/test-engine/shared/classification.ts";
import type {
  CoverageScope,
  CoverageScopeSummary,
  CoverageTrendPoint,
  IngestCoverage,
  RunDetail,
  WorkspaceCoverageComparisonRow,
  WorkspaceCoverageRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export type RawWorkspaceCoverage = {
  readonly workspace: string;
  readonly format: string;
  readonly linesTotal: number;
  readonly linesCovered: number;
  readonly functionsTotal: number;
  readonly functionsCovered: number;
  readonly branchesTotal: number;
  readonly branchesCovered: number;
  readonly s3Key: string | null;
};

export type RawCoverageRun = {
  readonly scope: string;
  readonly totalLines: number;
  readonly coveredLines: number;
  readonly totalFunctions: number;
  readonly coveredFunctions: number;
  readonly totalBranches: number;
  readonly coveredBranches: number;
  readonly workspaces: readonly RawWorkspaceCoverage[];
};

export function sumCoverageTotals(items: readonly IngestCoverage[]): {
  readonly totalLines: number;
  readonly coveredLines: number;
  readonly totalFunctions: number;
  readonly coveredFunctions: number;
  readonly totalBranches: number;
  readonly coveredBranches: number;
} {
  return items.reduce(
    (acc, item) => ({
      totalLines: acc.totalLines + item.linesTotal,
      coveredLines: acc.coveredLines + item.linesCovered,
      totalFunctions: acc.totalFunctions + item.functionsTotal,
      coveredFunctions: acc.coveredFunctions + item.functionsCovered,
      totalBranches: acc.totalBranches + item.branchesTotal,
      coveredBranches: acc.coveredBranches + item.branchesCovered,
    }),
    {
      totalLines: 0,
      coveredLines: 0,
      totalFunctions: 0,
      coveredFunctions: 0,
      totalBranches: 0,
      coveredBranches: 0,
    },
  );
}

export function toWorkspaceCoverageRow(
  ws: RawWorkspaceCoverage,
  scope: CoverageScope,
  runId: string,
  startedAt: Date,
): WorkspaceCoverageRow {
  return {
    workspace: ws.workspace,
    scope,
    format: ws.format,
    linesTotal: ws.linesTotal,
    linesCovered: ws.linesCovered,
    linePct: percent(ws.linesCovered, ws.linesTotal),
    functionsTotal: ws.functionsTotal,
    functionsCovered: ws.functionsCovered,
    functionPct: percent(ws.functionsCovered, ws.functionsTotal),
    branchesTotal: ws.branchesTotal,
    branchesCovered: ws.branchesCovered,
    branchPct: percent(ws.branchesCovered, ws.branchesTotal),
    s3Key: ws.s3Key,
    runId,
    startedAt: startedAt.toISOString(),
  };
}

export function buildRunCoverageDetail(
  cov: RawCoverageRun | null,
  runId: string,
  startedAt: Date,
): RunDetail["coverage"] {
  if (cov === null) {
    return null;
  }
  const scope = parseCoverageScope(cov.scope);
  return {
    scope,
    totalLines: cov.totalLines,
    coveredLines: cov.coveredLines,
    linePct: percent(cov.coveredLines, cov.totalLines),
    totalFunctions: cov.totalFunctions,
    coveredFunctions: cov.coveredFunctions,
    functionPct: percent(cov.coveredFunctions, cov.totalFunctions),
    totalBranches: cov.totalBranches,
    coveredBranches: cov.coveredBranches,
    branchPct: percent(cov.coveredBranches, cov.totalBranches),
    workspaces: cov.workspaces
      .map((ws) => toWorkspaceCoverageRow(ws, scope, runId, startedAt))
      .sort((a, b) => a.workspace.localeCompare(b.workspace)),
  };
}

export function toCoverageTrendPoint(
  cov: Omit<RawCoverageRun, "workspaces">,
  run: {
    readonly id: string;
    readonly pipelineNumber: number;
    readonly workflow: string;
    readonly branch: string;
    readonly commitSha: string;
    readonly startedAt: Date;
  },
): CoverageTrendPoint {
  return {
    runId: run.id,
    scope: parseCoverageScope(cov.scope),
    pipelineNumber: run.pipelineNumber,
    workflow: run.workflow,
    branch: run.branch,
    commitSha: run.commitSha,
    startedAt: run.startedAt.toISOString(),
    linesTotal: cov.totalLines,
    linesCovered: cov.coveredLines,
    linePct: percent(cov.coveredLines, cov.totalLines),
    functionsTotal: cov.totalFunctions,
    functionsCovered: cov.coveredFunctions,
    functionPct: percent(cov.coveredFunctions, cov.totalFunctions),
    branchesTotal: cov.totalBranches,
    branchesCovered: cov.coveredBranches,
    branchPct: percent(cov.coveredBranches, cov.totalBranches),
  };
}

export function buildCoverageScopeSummaries(
  entries: readonly {
    readonly scope: string;
    readonly totalLines: number;
    readonly coveredLines: number;
    readonly workspaceCount: number;
    readonly runId: string;
    readonly startedAt: Date;
  }[],
): CoverageScopeSummary[] {
  const byScope = new Map<
    CoverageScope,
    {
      readonly totalLines: number;
      readonly coveredLines: number;
      readonly workspaceCount: number;
      readonly runId: string;
      readonly startedAt: Date;
    }[]
  >();

  for (const entry of entries) {
    const scope = parseCoverageScope(entry.scope);
    const list = byScope.get(scope);
    if (list === undefined) {
      byScope.set(scope, [entry]);
    } else {
      list.push(entry);
    }
  }

  return COVERAGE_SCOPE_ORDER.map((scope) => {
    const list = byScope.get(scope);
    if (list === undefined || list.length === 0) {
      return {
        scope,
        latestLinePct: null,
        deltaLinePct: null,
        workspaceCount: 0,
        latestRunId: null,
        latestStartedAt: null,
      };
    }
    const sorted = [...list].sort(
      (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
    );
    const latest = sorted[0];
    const previous = sorted[1];
    if (latest === undefined) {
      return {
        scope,
        latestLinePct: null,
        deltaLinePct: null,
        workspaceCount: 0,
        latestRunId: null,
        latestStartedAt: null,
      };
    }
    const latestPct = percent(latest.coveredLines, latest.totalLines);
    const prevPct =
      previous === undefined
        ? null
        : percent(previous.coveredLines, previous.totalLines);
    const delta =
      prevPct === null ? null : Math.round((latestPct - prevPct) * 10) / 10;

    return {
      scope,
      latestLinePct: latestPct,
      deltaLinePct: delta,
      workspaceCount: latest.workspaceCount,
      latestRunId: latest.runId,
      latestStartedAt: latest.startedAt.toISOString(),
    };
  });
}

export function buildWorkspaceCoverageComparison(
  rows: readonly WorkspaceCoverageRow[],
): WorkspaceCoverageComparisonRow[] {
  const byWorkspace = new Map<
    string,
    {
      workspace: string;
      format: string;
      unitLinePct: number | null;
      browserLinePct: number | null;
      extendedLinePct: number | null;
      unitStartedAt: string | null;
      browserStartedAt: string | null;
      extendedStartedAt: string | null;
    }
  >();

  for (const row of rows) {
    let entry = byWorkspace.get(row.workspace);
    if (entry === undefined) {
      entry = {
        workspace: row.workspace,
        format: row.format,
        unitLinePct: null,
        browserLinePct: null,
        extendedLinePct: null,
        unitStartedAt: null,
        browserStartedAt: null,
        extendedStartedAt: null,
      };
      byWorkspace.set(row.workspace, entry);
    }
    switch (row.scope) {
      case "unit":
        if (entry.unitLinePct === null) {
          entry.unitLinePct = row.linePct;
          entry.unitStartedAt = row.startedAt;
          entry.format = row.format;
        }
        break;
      case "browser":
        if (entry.browserLinePct === null) {
          entry.browserLinePct = row.linePct;
          entry.browserStartedAt = row.startedAt;
        }
        break;
      case "extended":
        if (entry.extendedLinePct === null) {
          entry.extendedLinePct = row.linePct;
          entry.extendedStartedAt = row.startedAt;
        }
        break;
    }
  }

  return [...byWorkspace.values()].sort((a, b) =>
    a.workspace.localeCompare(b.workspace),
  );
}
