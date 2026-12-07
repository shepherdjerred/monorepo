import {
  SECURITY_LANES,
  type AttackSurfaceLane,
  type AttackSurfaceMap,
  type AttackSurfaceSubmodule,
  type AttackSurfaceTile,
  type ExposureLevel,
  type FindingSeverity,
  type PointStatus,
  type ProjectSummary,
  type SecurityLane,
  type TileTone,
} from "#shared/contract.ts";

export const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

export function highestSeverity(
  severities: readonly FindingSeverity[],
): FindingSeverity | null {
  let best: FindingSeverity | null = null;
  let bestRank = 0;
  for (const severity of severities) {
    const rank = SEVERITY_RANK[severity];
    if (rank > bestRank) {
      best = severity;
      bestRank = rank;
    }
  }
  return best;
}

export function computeTileTone(
  pointStatus: PointStatus,
  openFindingSeverities: readonly FindingSeverity[],
): TileTone {
  const worst = highestSeverity(openFindingSeverities);
  if (worst === "critical" || worst === "high") return "high_critical";
  if (worst === "medium") return "medium";
  if (pointStatus === "stale") return "stale";
  if (pointStatus === "verified") return "verified";
  return "unverified";
}

export type SurfaceSubmoduleInput = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly exposure: ExposureLevel;
  readonly pathGlobs: readonly string[];
  readonly sortOrder: number;
};

export type SurfacePointInput = {
  readonly id: string;
  readonly submoduleId: string;
  readonly key: string;
  readonly lane: SecurityLane;
  readonly title: string;
  readonly filePath: string;
  readonly symbol: string | null;
  readonly status: PointStatus;
};

export type SurfaceOpenFindingInput = {
  readonly id: string;
  readonly submoduleId: string | null;
  readonly severity: FindingSeverity;
  readonly pointIds: readonly string[];
};

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function emptyLane(lane: SecurityLane): AttackSurfaceLane {
  return {
    lane,
    tiles: [],
    totalCount: 0,
    verifiedCount: 0,
    staleCount: 0,
    unverifiedCount: 0,
  };
}

function compareTiles(
  left: AttackSurfaceTile,
  right: AttackSurfaceTile,
): number {
  return (
    left.filePath.localeCompare(right.filePath) ||
    left.title.localeCompare(right.title) ||
    left.key.localeCompare(right.key)
  );
}

function indexPointFindings(
  openFindings: readonly SurfaceOpenFindingInput[],
): ReadonlyMap<string, FindingSeverity[]> {
  const map = new Map<string, FindingSeverity[]>();
  for (const finding of openFindings) {
    for (const pointId of finding.pointIds) {
      const list = map.get(pointId);
      if (list === undefined) map.set(pointId, [finding.severity]);
      else list.push(finding.severity);
    }
  }
  return map;
}

function indexSubmoduleFindings(
  openFindings: readonly SurfaceOpenFindingInput[],
): ReadonlyMap<string, { openCount: number; highCriticalCount: number }> {
  const map = new Map<
    string,
    { openCount: number; highCriticalCount: number }
  >();
  for (const finding of openFindings) {
    if (finding.submoduleId === null) continue;
    const current = map.get(finding.submoduleId) ?? {
      openCount: 0,
      highCriticalCount: 0,
    };
    current.openCount += 1;
    if (finding.severity === "critical" || finding.severity === "high")
      current.highCriticalCount += 1;
    map.set(finding.submoduleId, current);
  }
  return map;
}

function buildSubmoduleSurface(
  submodule: SurfaceSubmoduleInput,
  points: readonly SurfacePointInput[],
  pointFindings: ReadonlyMap<string, readonly FindingSeverity[]>,
  findingCounts: { openCount: number; highCriticalCount: number },
): AttackSurfaceSubmodule {
  const lanes: Record<SecurityLane, AttackSurfaceLane> = {
    entry_point: emptyLane("entry_point"),
    trust_boundary: emptyLane("trust_boundary"),
    access_control: emptyLane("access_control"),
    sink: emptyLane("sink"),
    security_config: emptyLane("security_config"),
  };
  let verifiedCount = 0;
  let staleCount = 0;
  let unverifiedCount = 0;

  for (const point of points) {
    const severities = pointFindings.get(point.id) ?? [];
    const tile: AttackSurfaceTile = {
      id: point.id,
      key: point.key,
      title: point.title,
      filePath: point.filePath,
      symbol: point.symbol,
      status: point.status,
      tileTone: computeTileTone(point.status, severities),
      openFindingCount: severities.length,
      highestFindingSeverity: highestSeverity(severities),
    };
    const lane = lanes[point.lane];
    lane.tiles.push(tile);
    lane.totalCount += 1;
    if (point.status === "verified") {
      lane.verifiedCount += 1;
      verifiedCount += 1;
    } else if (point.status === "stale") {
      lane.staleCount += 1;
      staleCount += 1;
    } else {
      lane.unverifiedCount += 1;
      unverifiedCount += 1;
    }
  }

  for (const laneKey of SECURITY_LANES) {
    lanes[laneKey].tiles.sort(compareTiles);
  }

  const totalCount = points.length;
  const coveragePercent =
    totalCount === 0 ? 0 : roundOneDecimal((verifiedCount / totalCount) * 100);

  return {
    id: submodule.id,
    slug: submodule.slug,
    name: submodule.name,
    description: submodule.description,
    exposure: submodule.exposure,
    pathGlobs: [...submodule.pathGlobs],
    sortOrder: submodule.sortOrder,
    verifiedCount,
    staleCount,
    unverifiedCount,
    totalCount,
    coveragePercent,
    openFindingCount: findingCounts.openCount,
    highCriticalFindingCount: findingCounts.highCriticalCount,
    lanes,
  };
}

export function buildAttackSurfaceMap(
  project: ProjectSummary,
  submodules: readonly SurfaceSubmoduleInput[],
  points: readonly SurfacePointInput[],
  openFindings: readonly SurfaceOpenFindingInput[],
): AttackSurfaceMap {
  const pointFindings = indexPointFindings(openFindings);
  const submoduleFindings = indexSubmoduleFindings(openFindings);
  const pointsBySubmodule = new Map<string, SurfacePointInput[]>();
  for (const point of points) {
    const bucket = pointsBySubmodule.get(point.submoduleId);
    if (bucket === undefined) pointsBySubmodule.set(point.submoduleId, [point]);
    else bucket.push(point);
  }

  const orderedSubmodules = [...submodules].sort(
    (left, right) =>
      left.sortOrder - right.sortOrder || left.slug.localeCompare(right.slug),
  );
  const surfaceSubmodules = orderedSubmodules.map((submodule) =>
    buildSubmoduleSurface(
      submodule,
      pointsBySubmodule.get(submodule.id) ?? [],
      pointFindings,
      submoduleFindings.get(submodule.id) ?? {
        openCount: 0,
        highCriticalCount: 0,
      },
    ),
  );

  let verifiedPoints = 0;
  let stalePoints = 0;
  let unverifiedPoints = 0;
  for (const point of points) {
    if (point.status === "verified") verifiedPoints += 1;
    else if (point.status === "stale") stalePoints += 1;
    else unverifiedPoints += 1;
  }
  const totalPoints = points.length;
  const verifiedPercent =
    totalPoints === 0
      ? 0
      : roundOneDecimal((verifiedPoints / totalPoints) * 100);
  const staleUnverifiedPercent =
    totalPoints === 0 ? 0 : roundOneDecimal(100 - verifiedPercent);

  let highCriticalFindings = 0;
  let mediumFindings = 0;
  for (const finding of openFindings) {
    if (finding.severity === "critical" || finding.severity === "high")
      highCriticalFindings += 1;
    else if (finding.severity === "medium") mediumFindings += 1;
  }

  return {
    project,
    kpis: {
      totalPoints,
      verifiedPoints,
      stalePoints,
      unverifiedPoints,
      verifiedPercent,
      staleUnverifiedPercent,
      openFindings: openFindings.length,
      highCriticalFindings,
      mediumFindings,
    },
    submodules: surfaceSubmodules,
  };
}
