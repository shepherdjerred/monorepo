/**
 * The path Tracker's router declares for one issue, with `identifier` filled
 * in. Tracker is a workspace dependency, so a changed route reruns our tests.
 */
export async function trackerIssueRoute(identifier: string): Promise<string> {
  const source = await Bun.file(
    new URL("../../../tracker/src/client/router.tsx", import.meta.url),
  ).text();
  const path = /\broute\(\s*"(?<path>[^"]+)"\s*,\s*"issue"\s*(?:,\s*)?\)/u.exec(
    source,
  )?.groups?.["path"];
  if (path === undefined) {
    throw new Error(
      'No "issue" route declaration found in packages/tracker/src/client/router.tsx.',
    );
  }
  return path.replace(/\$\w+/u, identifier);
}
