export function url(host: string, path: string) {
  return new URL(path, `${host}/`).toString();
}

export function buildGrafanaExploreUrl(
  grafanaUrl: string,
  panes: unknown,
): string {
  const explore = new URL("explore", `${grafanaUrl.replace(/\/+$/u, "")}/`);
  explore.searchParams.set("schemaVersion", "1");
  explore.searchParams.set("orgId", "1");
  explore.searchParams.set("panes", JSON.stringify(panes));
  return explore.toString();
}
