export const CDK = "packages/homelab/src/cdk8s";
export const CLUSTER_BASELINE = `${CDK}/src/cluster-baseline.test.ts`;
export const MONITORING = `${CDK}/src/resources/monitoring/`;

// Resource builders and the registry name the inventoried objects. The deeper
// rules/ modules supply their bodies, and service probes have a separate chart.
function affectsMonitoringInventory(file: string): boolean {
  if (!file.startsWith(MONITORING)) return false;
  const source = file.slice(MONITORING.length);
  return (
    source !== "service-probes-chart.ts" &&
    source !== "smartmon-metrics.ts" &&
    /^(?:monitoring\/)?[^/.]+\.ts$/u.test(source)
  );
}

export function affectsChartInventory(test: string, file: string): boolean {
  return (
    file === `${CDK}/src/setup-charts.ts` ||
    file === `${CDK}/src/release-configuration.ts` ||
    file.startsWith(`${CDK}/src/catalog/`) ||
    file.startsWith(`${CDK}/src/resources/argo-applications/`) ||
    file.startsWith(`${CDK}/src/resources/cluster-baseline/`) ||
    (test === CLUSTER_BASELINE && affectsMonitoringInventory(file)) ||
    file.startsWith("packages/delivery/registrations/v2/")
  );
}
