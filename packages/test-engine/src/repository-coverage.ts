import { percent } from "./repository.ts";
import type {
  CoverageTrendPoint,
  IngestCoverage,
  RunDetail,
  WorkspaceCoverageRow,
} from "./shared/ingest-schema.ts";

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
  runId: string,
  startedAt: Date,
): WorkspaceCoverageRow {
  return {
    workspace: ws.workspace,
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
  return {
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
      .map((ws) => toWorkspaceCoverageRow(ws, runId, startedAt))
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
