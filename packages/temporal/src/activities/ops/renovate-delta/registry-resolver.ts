import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { z } from "zod";
import { sanitizeHttpsUrl } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const NpmRegistryMetadataSchema = z.object({
  homepage: z.string().optional(),
  repository: z
    .union([
      z.string(),
      z.object({
        url: z.string().optional(),
      }),
    ])
    .optional(),
});

const CratesIoMetadataSchema = z.object({
  crate: z.object({
    repository: z.string().nullable().optional(),
    homepage: z.string().nullable().optional(),
  }),
});

const PypiMetadataSchema = z.object({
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
};

export function splitOwnerRepo(
  slug: string | undefined,
): UpstreamRepoIdentity | undefined {
  if (slug === undefined) {
    return undefined;
  }
  const cleaned = slug
    .trim()
    .replace(/^(?:ghcr\.io|quay\.io|docker\.io|aqua|github|cargo)[:/]/iu, "")
    .replace(/\.git$/iu, "");
  if (cleaned.startsWith("@") || cleaned.startsWith("library/")) {
    return undefined;
  }
  const parts = cleaned.split("/");
  if (parts.length !== 2) {
    return undefined;
  }
  const [owner, name] = parts;
  return owner !== undefined &&
    name !== undefined &&
    owner !== "" &&
    name !== "" &&
    /^[\w.-]+$/u.test(owner) &&
    /^[\w.-]+$/u.test(name)
    ? { owner, name }
    : undefined;
}

export function parseRepoUrlToOwnerRepo(
  rawUrl: string | undefined,
): UpstreamRepoIdentity | undefined {
  if (rawUrl === undefined || rawUrl === "") {
    return undefined;
  }
  const normalized = rawUrl
    .trim()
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

async function fetchJsonSafely<T extends z.ZodType>(
  url: string,
  schema: T,
  fetchImpl: Fetch,
): Promise<z.infer<T> | undefined> {
  try {
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "shepherdjerred-temporal-renovate-delta/1.0",
      },
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? schema.parse(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

async function lookupNpmMetadata(
  packageName: string,
  fetchImpl: Fetch,
): Promise<ResolvedRegistryInfo | undefined> {
  const encoded = packageName.startsWith("@")
    ? `@${encodeURIComponent(packageName.slice(1))}`
    : encodeURIComponent(packageName);
  const doc = await fetchJsonSafely(
    `https://registry.npmjs.org/${encoded}`,
    NpmRegistryMetadataSchema,
    fetchImpl,
  );
  if (doc === undefined) {
    return undefined;
  }
  const repoRaw =
    typeof doc.repository === "string" ? doc.repository : doc.repository?.url;
  return {
    githubRepo:
      parseRepoUrlToOwnerRepo(repoRaw) ?? parseRepoUrlToOwnerRepo(doc.homepage),
    homepageUrl: sanitizeHttpsUrl(doc.homepage),
  };
}

async function lookupCratesMetadata(
  packageName: string,
  fetchImpl: Fetch,
): Promise<ResolvedRegistryInfo | undefined> {
  if (packageName.includes("/") || packageName.startsWith("@")) {
    return undefined;
  }
  const doc = await fetchJsonSafely(
    `https://crates.io/api/v1/crates/${encodeURIComponent(packageName)}`,
    CratesIoMetadataSchema,
    fetchImpl,
  );
  if (doc === undefined) {
    return undefined;
  }
  return {
    githubRepo:
      parseRepoUrlToOwnerRepo(doc.crate.repository ?? undefined) ??
      parseRepoUrlToOwnerRepo(doc.crate.homepage ?? undefined),
    homepageUrl: sanitizeHttpsUrl(doc.crate.homepage ?? undefined),
  };
}

async function lookupPypiMetadata(
  packageName: string,
  fetchImpl: Fetch,
): Promise<ResolvedRegistryInfo | undefined> {
  if (packageName.includes("/") || packageName.startsWith("@")) {
    return undefined;
  }
  const doc = await fetchJsonSafely(
    `https://pypi.org/pypi/${encodeURIComponent(packageName)}/json`,
    PypiMetadataSchema,
    fetchImpl,
  );
  if (doc === undefined) {
    return undefined;
  }
  const projectUrls = Object.values(doc.info.project_urls ?? {});
  let githubRepo = parseRepoUrlToOwnerRepo(doc.info.home_page ?? undefined);
  for (const url of projectUrls) {
    githubRepo ??= parseRepoUrlToOwnerRepo(url);
  }
  return {
    githubRepo,
    homepageUrl: sanitizeHttpsUrl(doc.info.home_page ?? undefined),
  };
}

function resolveDirectGithubRepo(
  candidate: ResolvedRenovateCandidate,
): UpstreamRepoIdentity | undefined {
  const explicitRepo =
    parseRepoUrlToOwnerRepo(candidate.sourceUrl) ??
    parseRepoUrlToOwnerRepo(candidate.changelogUrl) ??
    splitOwnerRepo(candidate.repoPin?.upstreamGithubRepo);
  if (explicitRepo !== undefined) {
    return explicitRepo;
  }

  if (
    candidate.ecosystem === "terraform" ||
    candidate.ecosystem === "terraform-provider"
  ) {
    const tfParts = splitOwnerRepo(
      candidate.lookupName ?? candidate.packageName,
    );
    if (tfParts !== undefined) {
      const repoName = tfParts.name.startsWith("terraform-provider-")
        ? tfParts.name
        : `terraform-provider-${tfParts.name}`;
      return { owner: tfParts.owner, name: repoName };
    }
  }

  return candidate.ecosystem === "github-tags" ||
    candidate.ecosystem === "github-releases"
    ? splitOwnerRepo(candidate.lookupName ?? candidate.packageName)
    : undefined;
}

async function lookupByEcosystem(
  packageName: string,
  ecosystem: string,
  fetchImpl: Fetch,
): Promise<ResolvedRegistryInfo | undefined> {
  const lower = ecosystem.toLowerCase();
  if (lower === "rust" || lower === "cargo" || lower === "crate") {
    return await lookupCratesMetadata(packageName, fetchImpl);
  }
  if (lower === "python" || lower === "pypi" || lower === "pip_requirements") {
    return await lookupPypiMetadata(packageName, fetchImpl);
  }
  return lower === "npm" || lower === "bun"
    ? await lookupNpmMetadata(packageName, fetchImpl)
    : undefined;
}

export async function resolveUpstreamRegistryInfo(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly fetchImpl?: Fetch;
}): Promise<ResolvedRegistryInfo> {
  const { candidate } = input;
  const directRepo = resolveDirectGithubRepo(candidate);
  const fallback: ResolvedRegistryInfo = {
    githubRepo: directRepo,
    homepageUrl: sanitizeHttpsUrl(
      candidate.changelogUrl ??
        candidate.sourceUrl ??
        candidate.repoPin?.overrideUrl,
    ),
  };
  return directRepo === undefined
    ? ((await lookupByEcosystem(
        candidate.lookupName ?? candidate.packageName,
        candidate.ecosystem,
        input.fetchImpl ?? fetch,
      )) ?? fallback)
    : fallback;
}
