/** Overview figures that need a scan of every stored execution. */
export type OverviewExecutionStats = {
  readonly totalExecutions: number;
  readonly flakyTestCount: number;
};
