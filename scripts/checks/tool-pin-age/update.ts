/**
 * Refreshes the recorded dates after a pin changes. This is the only part that
 * reads the network, and it runs on a developer's machine, never in CI.
 */

import { z } from "zod";

import {
  adoptedYoung,
  oldEnoughAt,
  type PinRecord,
  type Pins,
  type Records,
} from "./judge.ts";

export type Release = Pick<PinRecord, "released" | "source">;
/** A version's publication date, or undefined when upstream states none. */
export type ReleaseLookup = (
  tool: string,
  version: string,
) => Promise<Release | undefined>;

/** When the changed pins are adopted, and which tools were chosen by name. */
export type Adoption = Readonly<{
  now: Date;
  targeted?: ReadonlySet<string>;
}>;

const RemoteVersionsSchema = z.array(
  z.looseObject({
    version: z.string(),
    created_at: z.string().optional(),
    release_url: z.string().optional(),
  }),
);

/** Reads one version's date from `mise ls-remote <tool> --json` output. */
export function releaseFrom(
  output: string,
  tool: string,
  version: string,
): Release | undefined {
  const release = RemoteVersionsSchema.parse(JSON.parse(output)).find(
    (candidate) => candidate.version === version,
  );
  if (release?.created_at === undefined) return undefined;
  // Some backends omit the zone; their times are UTC.
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/u.test(release.created_at)
    ? release.created_at
    : `${release.created_at}Z`;
  return {
    released: new Date(zoned).toISOString(),
    source: release.release_url ?? `mise ls-remote ${tool} --json`,
  };
}

/** A record whose release has turned 30 days old since it was adopted. */
function readopted(record: PinRecord, now: Date): PinRecord {
  if (!adoptedYoung(record) || now < oldEnoughAt(record.released))
    return record;
  const { version, released, source } = record;
  return { version, released, adopted: now.toISOString(), source };
}

/**
 * Records for exactly the current pins. An unchanged pin keeps its record, a
 * changed one is looked up and adopted now, and a tool with no published date
 * is returned in `unknown` with no record, so the check keeps failing. A young
 * release of a tool in `targeted` is recorded as a targeted update.
 */
export async function updateRecords(
  pins: Pins,
  records: Records,
  { now, targeted = new Set() }: Adoption,
  lookup: ReleaseLookup,
): Promise<{ records: Records; unknown: string[] }> {
  const unpinned = [...targeted].filter((tool) => !(tool in pins));
  if (unpinned.length > 0) {
    throw new Error(`not pinned, so not updated: ${unpinned.join(", ")}`);
  }
  const mark = (tool: string, record: PinRecord): PinRecord =>
    targeted.has(tool) && adoptedYoung(record)
      ? { ...record, exception: { kind: "targeted" } }
      : record;
  const updated: Record<string, PinRecord> = {};
  const unknown: string[] = [];
  for (const [tool, version] of Object.entries(pins)) {
    const current = records[tool];
    if (current?.version === version) {
      updated[tool] = mark(tool, readopted(current, now));
      continue;
    }
    const release = await lookup(tool, version);
    if (release === undefined) {
      unknown.push(`${tool}@${version}`);
      continue;
    }
    updated[tool] = mark(tool, {
      version,
      released: release.released,
      adopted: now.toISOString(),
      source: release.source,
    });
  }
  return { records: updated, unknown };
}

const GitHubReleaseSchema = z.object({
  published_at: z.string().min(1),
  html_url: z.string().min(1),
});

const NpmRegistrySchema = z.object({
  time: z.record(z.string(), z.string()),
});

const NugetRegistrationSchema = z.object({
  published: z.string().min(1),
});

const DockerHubTagSchema = z.object({
  last_updated: z.string().min(1),
  digest: z.string().optional(),
});

const GRADLE_LINTER_COORDS: Readonly<
  Record<string, { repo: string; group: string; artifact: string }>
> = {
  errorprone: {
    repo: "https://repo1.maven.org/maven2",
    group: "com.google.errorprone",
    artifact: "error_prone_core",
  },
  nullaway: {
    repo: "https://repo1.maven.org/maven2",
    group: "com.uber.nullaway",
    artifact: "nullaway",
  },
  "errorprone-support": {
    repo: "https://repo1.maven.org/maven2",
    group: "tech.picnic.error-prone-support",
    artifact: "error-prone-contrib",
  },
  "google-java-format": {
    repo: "https://repo1.maven.org/maven2",
    group: "com.google.googlejavaformat",
    artifact: "google-java-format",
  },
  ktfmt: {
    repo: "https://repo1.maven.org/maven2",
    group: "org.jetbrains.kotlinx",
    artifact: "ktfmt",
  },
  pmd: {
    repo: "https://repo1.maven.org/maven2",
    group: "net.sourceforge.pmd",
    artifact: "pmd-java",
  },
  "plugin-errorprone": {
    repo: "https://plugins.gradle.org/m2",
    group: "net.ltgt.errorprone",
    artifact: "net.ltgt.errorprone.gradle.plugin",
  },
  "plugin-spotless": {
    repo: "https://plugins.gradle.org/m2",
    group: "com.diffplug.spotless",
    artifact: "spotless-plugin-gradle",
  },
};

async function lookupGitHubRelease(
  repo: string,
  tag: string,
): Promise<Release | undefined> {
  const res = await fetch(
    `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    { signal: AbortSignal.timeout(30_000) },
  );
  if (!res.ok) return undefined;
  const parsed = GitHubReleaseSchema.safeParse(await res.json());
  if (!parsed.success) return undefined;
  return {
    released: new Date(parsed.data.published_at).toISOString(),
    source: parsed.data.html_url,
  };
}

async function lookupNpmRelease(
  pkg: string,
  version: string,
): Promise<Release | undefined> {
  const url = `https://registry.npmjs.org/${encodeURIComponent(pkg)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return undefined;
  const parsed = NpmRegistrySchema.safeParse(await res.json());
  const published = parsed.success ? parsed.data.time[version] : undefined;
  return published === undefined
    ? undefined
    : { released: new Date(published).toISOString(), source: url };
}

async function lookupNugetRelease(
  name: string,
  version: string,
): Promise<Release | undefined> {
  const url = `https://api.nuget.org/v3/registration5-gz-semver2/${name.toLowerCase()}/${version.toLowerCase()}.json`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return undefined;
  const parsed = NugetRegistrationSchema.safeParse(await res.json());
  return parsed.success
    ? { released: new Date(parsed.data.published).toISOString(), source: url }
    : undefined;
}

async function lookupGradleLinterRelease(
  name: string,
  version: string,
): Promise<Release | undefined> {
  const coord = GRADLE_LINTER_COORDS[name];
  if (coord === undefined) return undefined;
  const groupPath = coord.group.replaceAll(".", "/");
  const url = `${coord.repo}/${groupPath}/${coord.artifact}/${version}/${coord.artifact}-${version}.pom`;
  const res = await fetch(url, {
    method: "HEAD",
    signal: AbortSignal.timeout(30_000),
  });
  const lastModified = res.ok ? res.headers.get("last-modified") : null;
  return lastModified === null
    ? undefined
    : { released: new Date(lastModified).toISOString(), source: url };
}

async function lookupStormForumPhpRelease(
  version: string,
): Promise<Release | undefined> {
  const [tag, expectedDigest] = version.split("@");
  if (tag === undefined) return undefined;
  const url = `https://hub.docker.com/v2/repositories/library/php/tags/${encodeURIComponent(tag)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return undefined;
  const parsed = DockerHubTagSchema.safeParse(await res.json());
  if (!parsed.success) return undefined;
  const digestMismatch =
    expectedDigest !== undefined &&
    parsed.data.digest !== undefined &&
    parsed.data.digest !== expectedDigest;
  return digestMismatch
    ? undefined
    : {
        released: new Date(parsed.data.last_updated).toISOString(),
        source: url,
      };
}

function stripDotfilesMisePrefix(tool: string): string | undefined {
  for (const prefix of ["dotfiles-mise:", "dotfiles-windows-mise:"]) {
    if (tool.startsWith(prefix)) return tool.slice(prefix.length);
  }
  return undefined;
}

const PREFIX_LOOKUPS: readonly [
  string,
  (name: string, version: string) => Promise<Release | undefined>,
][] = [
  ["npm:", lookupNpmRelease],
  ["dotnet-tool:", lookupNugetRelease],
  ["gradle-linter:", lookupGradleLinterRelease],
];

/**
 * Looks up the authoritative publication date for any pin managed by
 * `check-tool-pin-age`. Uses GitHub Releases for `node` (avoiding `mise
 * ls-remote`'s pre-release date-only timestamps) and `mise-lock:python`
 * (capturing `python-build-standalone` rebuild dates), plus npm, NuGet,
 * Maven Central / Gradle Plugin Portal, and Docker Hub for non-mise pins.
 */
export async function lookupPinRelease(
  tool: string,
  version: string,
  miseLookup: ReleaseLookup,
): Promise<Release | undefined> {
  const miseTool = stripDotfilesMisePrefix(tool);
  if (tool === "node" || miseTool === "node") {
    return lookupGitHubRelease("nodejs/node", `v${version}`);
  }
  if (miseTool !== undefined) return miseLookup(miseTool, version);
  if (tool === "mise-lock:python") {
    const tag = /\+(\d{8})$/u.exec(version)?.[1];
    return tag === undefined
      ? undefined
      : lookupGitHubRelease("astral-sh/python-build-standalone", tag);
  }
  for (const [prefix, fn] of PREFIX_LOOKUPS) {
    if (tool.startsWith(prefix)) return fn(tool.slice(prefix.length), version);
  }
  if (tool === "docker:storm-forum/php") {
    return lookupStormForumPhpRelease(version);
  }
  if (tool === "ci-image:pwsh") {
    return lookupGitHubRelease("PowerShell/PowerShell", `v${version}`);
  }
  if (tool === "ci-image:psscriptanalyzer") {
    return lookupGitHubRelease("PowerShell/PSScriptAnalyzer", version);
  }
  if (tool === "catalog:woodpecker-ci/plugin-git") {
    const tag = version.split("@")[0];
    return tag === undefined
      ? undefined
      : lookupGitHubRelease("woodpecker-ci/plugin-git", tag);
  }
  return tool.startsWith("catalog:") ? undefined : miseLookup(tool, version);
}
