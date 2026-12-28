import type { CiImages } from "#src/images.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { SCANNER_TIER } from "#src/pipeline/tiers.ts";
import { GLOBAL_SELECTOR_INPUTS } from "#src/pipeline/inputs.ts";
import {
  GIT_MAINTENANCE_OFF,
  SHALLOW_HISTORY_DEPTH,
} from "#src/pipeline/git-history.ts";

/**
 * Optional security scanners.
 *
 * Both lanes are advisory: FINDINGS must not block a merge, but a scanner that
 * fails to RUN must: a findings exit status (7 for Trivy, 1 for Semgrep) is
 * advisory, while a crash still fails the build.
 *
 * Woodpecker's `failure: ignore` is all-or-nothing and would swallow crashes
 * too, so the distinction moves into the command: findings exit 0 with a clear
 * log line, anything else propagates. That keeps the intent next to the logic
 * rather than in configuration a reader has to cross-reference.
 */

const DEPENDENCY_MANIFESTS = [
  "bun.lock",
  "**/bun.lock",
  "bunfig.toml",
  ".trivyignore",
  "package.json",
  "packages/**/package.json",
  "**/package-lock.json",
  "**/pnpm-lock.yaml",
  "**/yarn.lock",
  "**/go.mod",
  "**/go.sum",
  "**/Cargo.lock",
  "**/Cargo.toml",
  "**/Podfile.lock",
  "**/Package.resolved",
  "**/requirements*.txt",
  "**/Pipfile",
  "**/Pipfile.lock",
  "**/poetry.lock",
  "**/pyproject.toml",
  "**/uv.lock",
  "**/pom.xml",
  "**/build.gradle",
  "**/build.gradle.kts",
  "**/libs.versions.toml",
  "**/gradle.lockfile",
  "**/composer.json",
  "**/composer.lock",
  "**/*.csproj",
  "**/Directory.Packages.props",
  "**/packages.lock.json",
  ".mise.toml",
  "mise.lock",
  "Dockerfile",
  "**/Dockerfile",
  "**/Dockerfile.*",
  "patches/**",
  "turbo.json",
] as const;

/** Extensions Semgrep has rules for; anything else cannot produce a finding. */
const SEMGREP_SOURCE_GLOBS = [
  "**/*.astro",
  "**/*.c",
  "**/*.cjs",
  "**/*.cs",
  "**/*.cpp",
  "**/*.css",
  "**/*.dart",
  "**/*.ex",
  "**/*.exs",
  "**/*.h",
  "**/*.hcl",
  "**/*.hpp",
  "**/*.hs",
  "**/*.html",
  "**/*.go",
  "**/*.java",
  "**/*.js",
  "**/*.json",
  "**/*.jsx",
  "**/*.kt",
  "**/*.kts",
  "**/*.lua",
  "**/*.mjs",
  "**/*.php",
  "**/*.py",
  "**/*.proto",
  "**/*.rb",
  "**/*.rs",
  "**/*.scss",
  "**/*.scala",
  "**/*.sh",
  "**/*.sql",
  "**/*.swift",
  "**/*.tf",
  "**/*.ts",
  "**/*.cts",
  "**/*.mts",
  "**/*.tsx",
  "**/*.vue",
  "**/*.yaml",
  "**/*.yml",
] as const;

/**
 * Trivy's vulnerability database, supplied by the Temporal maintenance
 * worker's ci-trivy-db-refresh schedule through a shared claim. PR scans must
 * stay read-only so they cannot race the single refresh writer.
 */
const TRIVY_DB = {
  claim: "woodpecker-trivy-db",
  path: "/woodpecker/trivy-db",
} as const;

const TRIVY_FINDINGS_EXIT = 7;
const SEMGREP_FINDINGS_EXIT = 1;

function trivyCommands(isolated: boolean): string[] {
  const cache = isolated
    ? "--cache-backend memory --cache-dir /tmp/trivy"
    : `--cache-backend memory --cache-dir ${TRIVY_DB.path} --skip-db-update`;
  return [
    'echo "OPTIONAL SECURITY SCAN: HIGH/CRITICAL findings do not block merge; scanner failures do."',
    "set +e",
    `trivy fs ${cache} --scanners vuln --severity HIGH,CRITICAL --exit-code ${TRIVY_FINDINGS_EXIT.toString()} --skip-dirs node_modules --skip-dirs sandbox .`,
    "trivy_status=$?",
    "set -e",
    `if [ "$trivy_status" -eq ${TRIVY_FINDINGS_EXIT.toString()} ]; then`,
    '  echo "Trivy reported findings only; not failing this advisory lane."',
    "  exit 0",
    "fi",
    'exit "$trivy_status"',
  ];
}

function semgrepCommands(): string[] {
  return [
    'echo "OPTIONAL SECURITY SCAN: findings do not block merge; merge-base, config, and runtime failures do."',
    // A recent checkout has fresh Git metadata. Background maintenance can
    // rewrite shallow boundaries while the second fetch is reading them.
    ...GIT_MAINTENANCE_OFF,
    // The workspace is a golden clone checked out at the PR head, depth 1.
    // Fetch both histories deeply enough for the normal case, then unshallow
    // only for an older PR. No `--filter`: a filtered fetch makes the workspace
    // a partial clone and Git rewrites every local object, the whole 0.65 GiB
    // checkout, into a new pack on every run. Unfiltered, the fetch negotiates
    // against the golden's objects and writes only what is newer.
    // The ref update is forced: when the golden is more than the depth
    // behind main, the shallow fetch is truncated before the golden's
    // origin/main, so Git cannot prove a fast-forward and rejects it.
    `git fetch --no-tags --depth=${SHALLOW_HISTORY_DEPTH.toString()} origin "$(git rev-parse HEAD)" +main:refs/remotes/origin/main`,
    "if ! base=$(git merge-base origin/main HEAD); then",
    '  if [ "$(git rev-parse --is-shallow-repository)" != "true" ]; then',
    '    echo "semgrep could not resolve the PR merge-base" >&2',
    "    exit 2",
    "  fi",
    '  git fetch --no-tags --unshallow origin "$(git rev-parse HEAD)" +main:refs/remotes/origin/main',
    '  base=$(git merge-base origin/main HEAD) || { echo "semgrep could not resolve the PR merge-base" >&2; exit 2; }',
    "fi",
    "set +e",
    'semgrep scan --config .semgrep/p-default.yml --metrics=off --error --baseline-commit "$base" --exclude sandbox --exclude packages/temporal/src/activities/fetcher.ts .',
    "semgrep_status=$?",
    "set -e",
    `if [ "$semgrep_status" -eq ${SEMGREP_FINDINGS_EXIT.toString()} ]; then`,
    '  echo "Semgrep reported findings only; not failing this advisory lane."',
    "  exit 0",
    "fi",
    'exit "$semgrep_status"',
  ];
}

export function scannerSteps(
  images: CiImages,
  options: { readonly isolated?: boolean } = {},
): CiStep[] {
  const isolated = options.isolated === true;
  return [
    {
      key: "trivy",
      label: "trivy",
      image: images.catalog["aquasec/trivy"],
      commands: trivyCommands(isolated),
      shell: "sh",
      timeoutMinutes: 20,
      resources: SCANNER_TIER,
      events: ["pull_request"],
      ...(isolated ? {} : { volumes: [TRIVY_DB] }),
      changed: {
        include: [...GLOBAL_SELECTOR_INPUTS, ...DEPENDENCY_MANIFESTS],
        exclude: ["sandbox/**"],
      },
    },
    {
      key: "semgrep",
      label: "semgrep",
      image: images.catalog["semgrep/semgrep"],
      commands: semgrepCommands(),
      timeoutMinutes: 20,
      resources: SCANNER_TIER,
      events: ["pull_request"],
      changed: {
        include: [
          ...GLOBAL_SELECTOR_INPUTS,
          "patches/**",
          "turbo.json",
          "Dockerfile",
          "**/Dockerfile",
          "**/Dockerfile.*",
          ...SEMGREP_SOURCE_GLOBS,
        ],
        exclude: ["sandbox/**"],
      },
    },
  ];
}
