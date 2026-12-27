/** A report about an unused export can also mean a consumer was removed.
 * Use the paths for split order only. Require one complete, known section. */
export function unusedKnipPaths(lines: readonly string[]): string[] {
  const headers = lines.filter((line) => /^\S.* \(\d+\)$/u.test(line));
  const [header] = headers;
  if (header === undefined || headers.length !== 1) return [];
  const match = /^Unused (files|exported types) \(([1-9]\d*)\)$/u.exec(header);
  if (match === null) return [];
  const pattern =
    match[1] === "files"
      ? /^(\S+\.[cm]?[jt]sx?)$/u
      : /^\S+\s+(?:type|interface)\s+(\S+\.[cm]?[jt]sx?):\d+:\d+$/u;
  const start = lines.indexOf(header) + 1;
  const paths: string[] = [];
  for (const line of lines.slice(start)) {
    // The command wrapper prints a numbered source excerpt after Knip exits.
    if (/^\s*\d+ \|/u.test(line)) break;
    if (line.trim() === "") continue;
    const path = pattern.exec(line)?.[1];
    if (path === undefined) return [];
    paths.push(path);
  }
  return paths.length === Number(match[2]) ? [...new Set(paths)] : [];
}

export function rootCoverageFailed(lines: readonly string[]): boolean {
  const runs = lines.filter((line) =>
    line.startsWith("Checking migrated scripts in "),
  );
  return (
    runs.length === 1 &&
    runs[0]?.trim() === "Checking migrated scripts in scripts" &&
    lines.some((line) =>
      /^ERROR: Coverage for (?:functions|lines|statements|branches) \([\d.]+%\) does not meet global threshold/u.test(
        line,
      ),
    )
  );
}
