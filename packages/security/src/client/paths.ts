/**
 * Route path builders for the Hub Security module.
 * All paths live under `/security`.
 */
export const SECURITY_BASE_PATH = "/security";

export function allFindingsPath(): string {
  return `${SECURITY_BASE_PATH}/findings`;
}

export function findingRefPath(ref: string): string {
  return `${SECURITY_BASE_PATH}/findings/${encodeURIComponent(ref)}`;
}

export function projectSurfacePath(
  projectSlug: string,
  pointId?: string,
): string {
  const base = `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}`;
  return pointId === undefined
    ? base
    : `${base}?point=${encodeURIComponent(pointId)}`;
}

export function projectFindingsPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/findings`;
}

export function findingDetailPath(projectSlug: string, ref: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/findings/${encodeURIComponent(ref)}`;
}

export function projectScansPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/scans`;
}

export function projectLearningsPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/learnings`;
}

export function projectSettingsPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/settings`;
}
