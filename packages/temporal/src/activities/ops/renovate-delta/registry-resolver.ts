import type { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { z } from "zod";
import { sanitizePublicHttpsUrl } from "./http-safety.ts";
import {
  addLink,
  fetchJsonWithAttempt,
  lookupDockerMetadata,
  lookupHelmMetadata,
  lookupMavenMetadata,
  lookupNugetMetadata,
  verifyGithubRepo,
  type LookupContext,
  type PartialRegistryResult,
} from "./registry-ecosystem-lookups.ts";
import { normalizeDirectory } from "./registry-parsers.ts";
import { normalizeVersionString, sanitizeHttpsUrl } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const NpmSchema = z.object({
  homepage: z.string().optional(),
  repository: z
    .union([
      z.string(),
      z.object({
        url: z.string().optional(),
        directory: z.string().optional(),
      }),
    ])
    .optional(),
});
const CratesSchema = z.object({
  crate: z.object({
    repository: z.string().nullable().optional(),
    homepage: z.string().nullable().optional(),
  }),
});
const PypiSchema = z.object({
  info: z.object({
    home_page: z.string().nullable().optional(),
    project_urls: z.record(z.string(), z.string()).nullable().optional(),
  }),
});

export type UpstreamRepoIdentity = {
  readonly owner: string;
  readonly name: string;
};
export type ResolvedRegistryInfo = {
  readonly githubRepo: UpstreamRepoIdentity | undefined;
  readonly homepageUrl: string | undefined;
  readonly repoDirectory?: string | undefined;
  readonly changelogUrl?: string | undefined;
  readonly registryUrl?: string | undefined;
  readonly embeddedNotes?: string | undefined;
  readonly bestLinks?: readonly RenovateLink[] | undefined;
  readonly attempts?: readonly RenovateAttempt[] | undefined;
};

export function splitOwnerRepo(
  slug: string | undefined,
): UpstreamRepoIdentity | undefined {
  if (slug === undefined) return undefined;
  const cleaned = slug
    .trim()
    .replace(/^(?:ghcr\.io|quay\.io|docker\.io|aqua|github|cargo)[:/]/iu, "")
    .replace(/\.git$/iu, "");
  if (cleaned.startsWith("@") || cleaned.startsWith("library/"))
    return undefined;
  const parts = cleaned.split("/");
  if (parts.length !== 2) return undefined;
  const [owner, name] = parts;
  return owner !== undefined &&
    name !== undefined &&
    /^[\w.-]+$/u.test(owner) &&
    /^[\w.-]+$/u.test(name)
    ? { owner, name }
    : undefined;
}

export function parseRepoUrlToOwnerRepo(
  rawUrl: string | undefined,
): UpstreamRepoIdentity | undefined {
  if (rawUrl === undefined || rawUrl === "") return undefined;
  const normalized = rawUrl
    .trim()
    .replace(/^scm:git:/iu, "")
    .replace(/^git\+/iu, "")
    .replace(/^git:\/\/github\.com\//iu, "https://github.com/")
    .replace(/^ssh:\/\/git@github\.com\//iu, "https://github.com/")
    .replace(/^git@github\.com:/iu, "https://github.com/");
  try {
    const url = new URL(normalized);
    if (
      url.hostname === "github.com" &&
      url.username === "" &&
      url.password === ""
    ) {
      return splitOwnerRepo(url.pathname.split("/").slice(1, 3).join("/"));
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function lookupNpmMetadata(
  ctx: LookupContext,
): Promise<PartialRegistryResult> {
  const registryUrl = `https://www.npmjs.com/package/${ctx.packageName}`;
  addLink(ctx.links, "registry", "npm", registryUrl);
  const encoded = ctx.packageName.startsWith("@")
    ? `@${encodeURIComponent(ctx.packageName.slice(1))}`
    : encodeURIComponent(ctx.packageName);
  const targetVersion = normalizeVersionString(ctx.candidate.targetVersion);
  const metadataPath =
    targetVersion === null
      ? encoded
      : `${encoded}/${encodeURIComponent(targetVersion)}`;
  const doc = await fetchJsonWithAttempt(
    ctx,
    "npm-registry",
    `https://registry.npmjs.org/${metadataPath}`,
    NpmSchema,
  );
  if (doc === undefined) return { registryUrl };
  const repoObj =
    typeof doc.repository === "string"
      ? { url: doc.repository }
      : doc.repository;
  return {
    githubRepo:
      parseRepoUrlToOwnerRepo(repoObj?.url) ??
      parseRepoUrlToOwnerRepo(doc.homepage),
    homepageUrl: sanitizeHttpsUrl(doc.homepage),
    repoDirectory: normalizeDirectory(repoObj?.directory),
    registryUrl,
  };
}

async function lookupCratesMetadata(
  ctx: LookupContext,
  hasDirect: boolean,
): Promise<PartialRegistryResult> {
  if (ctx.packageName.includes("/") || ctx.packageName.startsWith("@"))
    return {};
  const encoded = encodeURIComponent(ctx.packageName);
  const registryUrl = `https://crates.io/crates/${encoded}`;
  addLink(ctx.links, "registry", "crates.io", registryUrl);
  addLink(ctx.links, "docs", "docs.rs", `https://docs.rs/${encoded}`);
  if (hasDirect) return { registryUrl };
  const doc = await fetchJsonWithAttempt(
    ctx,
    "crates-io",
    `https://crates.io/api/v1/crates/${encoded}`,
    CratesSchema,
  );
  if (doc === undefined) return { registryUrl };
  return {
    githubRepo:
      parseRepoUrlToOwnerRepo(doc.crate.repository ?? undefined) ??
      parseRepoUrlToOwnerRepo(doc.crate.homepage ?? undefined),
    homepageUrl: sanitizeHttpsUrl(doc.crate.homepage ?? undefined),
    registryUrl,
  };
}

async function lookupPypiMetadata(
  ctx: LookupContext,
): Promise<PartialRegistryResult> {
  if (ctx.packageName.includes("/") || ctx.packageName.startsWith("@"))
    return {};
  const encoded = encodeURIComponent(ctx.packageName);
  const registryUrl = `https://pypi.org/project/${encoded}/`;
  addLink(ctx.links, "registry", "PyPI", registryUrl);
  const targetVersion = normalizeVersionString(ctx.candidate.targetVersion);
  const versionPath =
    targetVersion === null ? "" : `/${encodeURIComponent(targetVersion)}`;
  const doc = await fetchJsonWithAttempt(
    ctx,
    "pypi",
    `https://pypi.org/pypi/${encoded}${versionPath}/json`,
    PypiSchema,
  );
  if (doc === undefined) return { registryUrl };
  let githubRepo = parseRepoUrlToOwnerRepo(doc.info.home_page ?? undefined);
  let changelogUrl: string | undefined;
  for (const [key, value] of Object.entries(doc.info.project_urls ?? {})) {
    githubRepo ??= parseRepoUrlToOwnerRepo(value);
    if (
      changelogUrl === undefined &&
      /changelog|release.?notes|changes|history/iu.test(key)
    ) {
      changelogUrl = sanitizePublicHttpsUrl(value);
    }
  }
  if (changelogUrl !== undefined)
    addLink(ctx.links, "changelog", "Changelog", changelogUrl);
  return {
    githubRepo,
    homepageUrl: sanitizeHttpsUrl(doc.info.home_page ?? undefined),
    changelogUrl,
    registryUrl,
  };
}

function lookupGoMetadata(ctx: LookupContext): PartialRegistryResult {
  const norm = normalizeVersionString(ctx.candidate.targetVersion);
  const docsUrl =
    norm === null
      ? `https://pkg.go.dev/${ctx.packageName}`
      : `https://pkg.go.dev/${ctx.packageName}@v${norm}`;
  addLink(ctx.links, "docs", "pkg.go.dev", docsUrl);
  if (!ctx.packageName.startsWith("github.com/"))
    return { registryUrl: docsUrl };
  const [owner, name, ...subpath] = ctx.packageName
    .slice("github.com/".length)
    .split("/")
    .filter(Boolean);
  const dirParts = subpath.filter((seg) => !/^v\d+$/u.test(seg));
  return {
    githubRepo:
      owner !== undefined && name !== undefined
        ? splitOwnerRepo(`${owner}/${name}`)
        : undefined,
    repoDirectory:
      dirParts.length > 0 ? normalizeDirectory(dirParts.join("/")) : undefined,
    registryUrl: docsUrl,
  };
}

function resolveDirectGithubRepo(
  candidate: ResolvedRenovateCandidate,
): UpstreamRepoIdentity | undefined {
  const explicit =
    parseRepoUrlToOwnerRepo(candidate.sourceUrl) ??
    parseRepoUrlToOwnerRepo(candidate.changelogUrl) ??
    splitOwnerRepo(candidate.repoPin?.upstreamGithubRepo);
  if (explicit !== undefined) return explicit;
  if (
    candidate.ecosystem === "terraform" ||
    candidate.ecosystem === "terraform-provider"
  ) {
    const tf = splitOwnerRepo(candidate.lookupName ?? candidate.packageName);
    if (tf !== undefined) {
      return {
        owner: tf.owner,
        name: tf.name.startsWith("terraform-provider-")
          ? tf.name
          : `terraform-provider-${tf.name}`,
      };
    }
  }
  const hasGitShaDigests =
    candidate.currentDigest !== undefined &&
    candidate.currentDigest !== null &&
    candidate.targetDigest !== undefined &&
    candidate.targetDigest !== null &&
    /^[a-f0-9]{40}$/u.test(candidate.currentDigest) &&
    /^[a-f0-9]{40}$/u.test(candidate.targetDigest);
  return candidate.ecosystem === "github-tags" ||
    candidate.ecosystem === "github-releases" ||
    candidate.ecosystem === "git-refs" ||
    hasGitShaDigests
    ? splitOwnerRepo(candidate.lookupName ?? candidate.packageName)
    : undefined;
}

type EcosystemHandler = (
  ctx: LookupContext,
  hasDirect: boolean,
) => Promise<PartialRegistryResult> | PartialRegistryResult;
const ECOSYSTEM_HANDLERS: Readonly<Record<string, EcosystemHandler>> = {
  go: lookupGoMetadata,
  gomod: lookupGoMetadata,
  docker: lookupDockerMetadata,
  helm: lookupHelmMetadata,
  "helm-values": lookupHelmMetadata,
  helmfile: lookupHelmMetadata,
  nuget: lookupNugetMetadata,
  maven: lookupMavenMetadata,
  gradle: lookupMavenMetadata,
  rust: lookupCratesMetadata,
  cargo: lookupCratesMetadata,
  crate: lookupCratesMetadata,
  crates: lookupCratesMetadata,
  python: lookupPypiMetadata,
  pypi: lookupPypiMetadata,
  pip_requirements: lookupPypiMetadata,
  npm: lookupNpmMetadata,
  bun: lookupNpmMetadata,
};

function sameGithubRepo(
  left: UpstreamRepoIdentity,
  right: UpstreamRepoIdentity | undefined,
): boolean {
  return (
    right !== undefined &&
    left.owner.toLowerCase() === right.owner.toLowerCase() &&
    left.name.toLowerCase() === right.name.toLowerCase()
  );
}

function buildResolvedInfo(
  githubRepo: UpstreamRepoIdentity | undefined,
  homepageUrl: string | undefined,
  eco: PartialRegistryResult,
  ctx: LookupContext,
): ResolvedRegistryInfo {
  if (githubRepo !== undefined) {
    addLink(
      ctx.links,
      "repo",
      `${githubRepo.owner}/${githubRepo.name}`,
      `https://github.com/${githubRepo.owner}/${githubRepo.name}`,
    );
  }
  const filteredLinks =
    githubRepo === undefined
      ? ctx.links
      : ctx.links.filter(
          (link) =>
            !link.url.startsWith("https://www.npmjs.com/package/") &&
            !link.url.startsWith("https://npmjs.com/package/"),
        );
  return {
    githubRepo,
    homepageUrl,
    ...(eco.repoDirectory === undefined
      ? {}
      : { repoDirectory: eco.repoDirectory }),
    ...(eco.changelogUrl === undefined
      ? {}
      : { changelogUrl: eco.changelogUrl }),
    ...(eco.registryUrl === undefined ? {} : { registryUrl: eco.registryUrl }),
    ...(eco.embeddedNotes === undefined
      ? {}
      : { embeddedNotes: eco.embeddedNotes }),
    ...(filteredLinks.length === 0 ? {} : { bestLinks: filteredLinks }),
    ...(ctx.attempts.length === 0 ? {} : { attempts: ctx.attempts }),
  };
}

export async function resolveUpstreamRegistryInfo(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly fetchImpl?: Fetch;
  readonly github?: Pick<GitHubClient, "repoInfo">;
  readonly now?: Date;
}): Promise<ResolvedRegistryInfo> {
  const { candidate } = input;
  const ctx: LookupContext = {
    candidate,
    packageName: candidate.lookupName ?? candidate.packageName,
    fetchImpl: input.fetchImpl ?? fetch,
    github: input.github,
    checkedAt: (input.now ?? new Date()).toISOString(),
    attempts: [],
    links: [],
    splitOwnerRepo,
    parseRepoUrlToOwnerRepo,
  };
  const directRepo = resolveDirectGithubRepo(candidate);
  const handler = ECOSYSTEM_HANDLERS[candidate.ecosystem.toLowerCase()];
  const eco =
    handler === undefined ? {} : await handler(ctx, directRepo !== undefined);

  let githubRepo = directRepo ?? eco.githubRepo;
  let homepageUrl = eco.homepageUrl ?? sanitizeHttpsUrl(candidate.sourceUrl);

  if (
    githubRepo !== undefined &&
    ctx.github !== undefined &&
    eco.repoInfoVerified !== true
  ) {
    const canonical = await verifyGithubRepo(
      ctx,
      githubRepo,
      "github-repo-info",
    );
    if (canonical !== undefined) {
      githubRepo = canonical.repo;
      homepageUrl = canonical.homepage ?? homepageUrl;
    }
  }
  if (
    eco.githubRepo !== undefined &&
    !sameGithubRepo(eco.githubRepo, directRepo) &&
    !sameGithubRepo(eco.githubRepo, githubRepo)
  ) {
    eco.repoDirectory = undefined;
  }
  return buildResolvedInfo(githubRepo, homepageUrl, eco, ctx);
}
