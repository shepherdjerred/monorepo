const STORM_FORUM_PHP_RE = /^FROM\s+php:(\S+)\s+AS\s+runtime\b/mu;
const CI_IMAGE_PWSH_RE = /^ARG\s+PWSH_VERSION=(\S+)\s*$/mu;
const CI_IMAGE_PSSCRIPTANALYZER_RE =
  /^ARG\s+PSSCRIPTANALYZER_VERSION=(\S+)\s*$/mu;

function matchRequiredPin(
  source: string,
  pattern: RegExp,
  label: string,
): string {
  const match = pattern.exec(source);
  if (match?.[1] === undefined) throw new Error(`missing ${label}`);
  return match[1];
}

/** Extracts Dockerfile-pinned tool versions judged by `check-tool-pin-age`. */
export function parseDockerfilePins(sources: {
  stormForumDockerfile: string;
  ciImageDockerfile: string;
}): Record<string, string> {
  return {
    "docker:storm-forum/php": matchRequiredPin(
      sources.stormForumDockerfile,
      STORM_FORUM_PHP_RE,
      "`FROM php:<tag>@<digest> AS runtime` in storm-forum/Dockerfile",
    ),
    "ci-image:pwsh": matchRequiredPin(
      sources.ciImageDockerfile,
      CI_IMAGE_PWSH_RE,
      "pwsh version ARG in ci/ci-image/Dockerfile",
    ),
    "ci-image:psscriptanalyzer": matchRequiredPin(
      sources.ciImageDockerfile,
      CI_IMAGE_PSSCRIPTANALYZER_RE,
      "PSScriptAnalyzer version ARG in ci/ci-image/Dockerfile",
    ),
  };
}
