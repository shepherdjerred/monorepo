/**
 * Workspaces whose tasks read another package's files without a workspace
 * dependency on it, so the affected package graph misses them.
 */
export const UNDECLARED_READERS: readonly {
  readonly input: string;
  readonly readers: readonly string[];
}[] = [
  {
    // The shared theme's title consistency test reads player pages. The docs
    // already depend on the theme, so the reverse edge would create a cycle.
    input: "packages/ts-mc-docs/src/content/docs/",
    readers: ["@shepherdjerred/storm-theme"],
  },
  {
    // Cargo path dependency. A workspace edge would make the services' browser
    // suites build Rust, which the Playwright image cannot.
    input: "packages/otel-rust/",
    readers: ["@shepherdjerred/charts", "@shepherdjerred/ci-cache"],
  },
  {
    // homelab's scripts import cdk8s modules, and its import-cycle check covers
    // both. cdk8s already depends on homelab, so the reverse edge would create
    // a cycle.
    input: "packages/homelab/src/cdk8s/",
    readers: ["homelab"],
  },
];

/** The Turbo filters that select the readers of the changed files. */
export function undeclaredReaderFilters(
  changedFiles: readonly string[],
): string[] {
  return UNDECLARED_READERS.filter(({ input }) =>
    changedFiles.some((file) => file.startsWith(input)),
  ).flatMap(({ readers }) => readers.map((name) => `--filter=${name}`));
}
