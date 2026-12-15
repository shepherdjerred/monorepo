import type { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateAttemptOutcome,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { z } from "zod";
import { fetchPublicHttpsText, sanitizePublicHttpsUrl } from "./http-safety.ts";
import {
  cleanMavenXmlValue,
  decodeXmlEntities,
  parseDockerImageRef,
  type UpstreamRepoIdentity,
} from "./registry-parsers.ts";
import { normalizeVersionString } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const REGISTRY_TIMEOUT_MS = 10_000;

const ArtifactHubSchema = z.object({
  home_url: z.string().nullable().optional(),
  links: z
    .array(z.object({ name: z.string().optional(), url: z.string() }))
    .nullable()
    .optional(),
  repository: z.object({ url: z.string().optional() }).nullable().optional(),
});

export type LookupContext = {
  readonly candidate: ResolvedRenovateCandidate;
  readonly packageName: string;
  readonly fetchImpl: Fetch;
  readonly github?: Pick<GitHubClient, "repoInfo"> | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
  readonly links: RenovateLink[];
  readonly splitOwnerRepo: (
    slug: string | undefined,
  ) => UpstreamRepoIdentity | undefined;
  readonly parseRepoUrlToOwnerRepo: (
    rawUrl: string | undefined,
  ) => UpstreamRepoIdentity | undefined;
};

export type PartialRegistryResult = {
  githubRepo?: UpstreamRepoIdentity | undefined;
  homepageUrl?: string | undefined;
  repoDirectory?: string | undefined;
  changelogUrl?: string | undefined;
  registryUrl?: string | undefined;
  embeddedNotes?: string | undefined;
  repoInfoVerified?: boolean | undefined;
};

export type AttemptInput = {
  readonly source: string;
  readonly outcome: RenovateAttemptOutcome;
  readonly detail: string;
  readonly url?: string | undefined;
};

export function recordAttempt(ctx: LookupContext, entry: AttemptInput): void {
  const safeUrl = sanitizePublicHttpsUrl(entry.url);
  ctx.attempts.push({
    source: entry.source.slice(0, 40),
    ...(safeUrl === undefined ? {} : { url: safeUrl }),
    outcome: entry.outcome,
    detail: entry.detail.slice(0, 240),
    checkedAt: ctx.checkedAt,
  });
}

export function addLink(
  links: RenovateLink[],
  kind: RenovateLink["kind"],
  label: string,
  rawUrl: string | undefined,
): void {
  const url = sanitizePublicHttpsUrl(rawUrl);
  if (url !== undefined && !links.some((item) => item.url === url)) {
    links.push({ kind, label: label.slice(0, 80), url });
  }
}

export async function fetchJsonWithAttempt<T extends z.ZodType>(
  ctx: LookupContext,
  source: string,
  url: string,
  schema: T,
): Promise<z.infer<T> | undefined> {
  const result = await fetchPublicHttpsText({
    url,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: REGISTRY_TIMEOUT_MS,
    accept: "application/json",
  });
  if (!result.ok) {
    recordAttempt(ctx, {
      source,
      outcome: result.status === 404 ? "miss" : "error",
      detail: result.reason,
      url,
    });
    return undefined;
  }
  try {
    const parsed = schema.safeParse(JSON.parse(result.text));
    if (!parsed.success) {
      recordAttempt(ctx, {
        source,
        outcome: "error",
        detail: "Unexpected JSON shape",
        url,
      });
      return undefined;
    }
    recordAttempt(ctx, {
      source,
      outcome: "hit",
      detail: "Resolved registry metadata",
      url,
    });
    return parsed.data;
  } catch {
    recordAttempt(ctx, {
      source,
      outcome: "error",
      detail: "Invalid JSON payload",
      url,
    });
    return undefined;
  }
}

export async function verifyGithubRepo(
  ctx: LookupContext,
  repo: UpstreamRepoIdentity,
  source: string,
): Promise<
  | {
      readonly repo: UpstreamRepoIdentity;
      readonly homepage?: string | undefined;
    }
  | undefined
> {
  const repoUrl = `https://github.com/${repo.owner}/${repo.name}`;
  if (ctx.github === undefined) {
    recordAttempt(ctx, {
      source,
      outcome: "skipped",
      detail: `Skipped verification for ${repo.owner}/${repo.name}`,
    });
    return undefined;
  }
  try {
    const info = await ctx.github.repoInfo(repo);
    if (info === undefined) {
      recordAttempt(ctx, {
        source,
        outcome: "miss",
        detail: "Repository not found on GitHub",
        url: repoUrl,
      });
      return undefined;
    }
    recordAttempt(ctx, {
      source,
      outcome: "hit",
      detail: `Verified canonical repo ${info.owner}/${info.name}`,
      url: info.htmlUrl,
    });
    return {
      repo: { owner: info.owner, name: info.name },
      homepage: sanitizePublicHttpsUrl(info.homepage ?? undefined),
    };
  } catch (error: unknown) {
    recordAttempt(ctx, {
      source,
      outcome: "error",
      detail: error instanceof Error ? error.message : String(error),
      url: repoUrl,
    });
    return undefined;
  }
}

function parseRegistryHost(rawUrl: string | undefined): string | undefined {
  if (rawUrl === undefined || rawUrl === "") return;
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return;
  }
}

export async function lookupDockerMetadata(
  ctx: LookupContext,
  hasDirect: boolean,
): Promise<PartialRegistryResult> {
  const rawRef = ctx.candidate.packageName.includes("/")
    ? ctx.candidate.packageName
    : ctx.packageName;
  const registryHost = parseRegistryHost(ctx.candidate.repoPin?.registryUrl);
  const firstSegment = rawRef.split("/")[0] ?? "";
  const imageRef =
    registryHost !== undefined &&
    registryHost !== "docker.io" &&
    registryHost !== "index.docker.io" &&
    !firstSegment.includes(".")
      ? `${registryHost}/${rawRef}`
      : rawRef;
  const parsed = parseDockerImageRef(imageRef, ctx.splitOwnerRepo);
  if (parsed.registryLabel !== undefined && parsed.registryUrl !== undefined) {
    addLink(ctx.links, "registry", parsed.registryLabel, parsed.registryUrl);
  }
  if (hasDirect || parsed.inferredRepo === undefined)
    return { registryUrl: parsed.registryUrl };
  const verified = await verifyGithubRepo(
    ctx,
    parsed.inferredRepo,
    "docker-github-verify",
  );
  return {
    githubRepo: verified?.repo,
    homepageUrl: verified?.homepage,
    registryUrl: parsed.registryUrl,
    repoInfoVerified: verified !== undefined,
  };
}

export async function lookupMavenMetadata(
  ctx: LookupContext,
  hasDirect: boolean,
): Promise<PartialRegistryResult> {
  const parts = ctx.packageName
    .trim()
    .split(ctx.packageName.includes(":") ? ":" : "/")
    .filter(Boolean);
  const version =
    normalizeVersionString(ctx.candidate.targetVersion) ??
    ctx.candidate.targetVersion.trim();
  const [groupId, artifactId] = parts;
  if (
    groupId === undefined ||
    artifactId === undefined ||
    version === "" ||
    parts.length !== 2
  )
    return {};
  const registryUrl = `https://central.sonatype.com/artifact/${encodeURIComponent(groupId)}/${encodeURIComponent(artifactId)}/${encodeURIComponent(version)}`;
  if (hasDirect) {
    addLink(ctx.links, "registry", "Maven Central", registryUrl);
    return { registryUrl };
  }
  const groupPath = groupId
    .split(".")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const pomUrl = `https://repo1.maven.org/maven2/${groupPath}/${encodeURIComponent(artifactId)}/${encodeURIComponent(version)}/${encodeURIComponent(artifactId)}-${encodeURIComponent(version)}.pom`;
  const res = await fetchPublicHttpsText({
    url: pomUrl,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: REGISTRY_TIMEOUT_MS,
    accept: "application/xml, text/xml",
  });
  if (!res.ok) {
    recordAttempt(ctx, {
      source: "maven-central",
      outcome: res.status === 404 ? "miss" : "error",
      detail: res.reason,
      url: pomUrl,
    });
    return {};
  }
  addLink(ctx.links, "registry", "Maven Central", registryUrl);
  recordAttempt(ctx, {
    source: "maven-central",
    outcome: "hit",
    detail: "Fetched Maven POM XML",
    url: pomUrl,
  });
  const scmBlock = /<scm\b[^>]*>([\s\S]*?)<\/scm>/iu.exec(res.text)?.[1] ?? "";
  const scmUrl =
    cleanMavenXmlValue(/<url>([\s\S]*?)<\/url>/iu.exec(scmBlock)?.[1]) ??
    cleanMavenXmlValue(
      /<connection>([\s\S]*?)<\/connection>/iu.exec(scmBlock)?.[1],
    );
  const stripped = res.text.replaceAll(
    /<(?:parent|licenses|developers|scm|dependencies|organization|issueManagement)\b[^>]*>[\s\S]*?<\/(?:parent|licenses|developers|scm|dependencies|organization|issueManagement)>/giu,
    "",
  );
  const projectUrl = cleanMavenXmlValue(
    /<url>([\s\S]*?)<\/url>/iu.exec(stripped)?.[1],
  );
  return {
    githubRepo:
      ctx.parseRepoUrlToOwnerRepo(scmUrl) ??
      ctx.parseRepoUrlToOwnerRepo(projectUrl),
    homepageUrl:
      sanitizePublicHttpsUrl(projectUrl) ?? sanitizePublicHttpsUrl(scmUrl),
    registryUrl,
  };
}

export async function lookupNugetMetadata(
  ctx: LookupContext,
): Promise<PartialRegistryResult> {
  const rawVer = ctx.candidate.targetVersion.trim();
  const lowerId = ctx.packageName.trim().toLowerCase();
  const lowerVer = (normalizeVersionString(rawVer) ?? rawVer).toLowerCase();
  const registryUrl = `https://www.nuget.org/packages/${encodeURIComponent(ctx.packageName)}/${encodeURIComponent(rawVer)}`;
  addLink(ctx.links, "registry", "NuGet", registryUrl);
  if (lowerId === "" || lowerVer === "") return { registryUrl };
  const nuspecUrl = `https://api.nuget.org/v3-flatcontainer/${encodeURIComponent(lowerId)}/${encodeURIComponent(lowerVer)}/${encodeURIComponent(lowerId)}.nuspec`;
  const res = await fetchPublicHttpsText({
    url: nuspecUrl,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: REGISTRY_TIMEOUT_MS,
    accept: "application/xml, text/xml",
  });
  if (!res.ok) {
    recordAttempt(ctx, {
      source: "nuget",
      outcome: res.status === 404 ? "miss" : "error",
      detail: res.reason,
      url: nuspecUrl,
    });
    return { registryUrl };
  }
  recordAttempt(ctx, {
    source: "nuget",
    outcome: "hit",
    detail: "Fetched NuGet .nuspec metadata",
    url: nuspecUrl,
  });
  const repoAttr = /<repository\b[^>]+url=["']([^"']+)["']/iu.exec(
    res.text,
  )?.[1];
  const projectUrl = decodeXmlEntities(
    /<projectUrl>([\s\S]*?)<\/projectUrl>/iu.exec(res.text)?.[1] ?? "",
  ).trim();
  const rawNotes = decodeXmlEntities(
    /<releaseNotes>([\s\S]*?)<\/releaseNotes>/iu.exec(res.text)?.[1] ?? "",
  ).trim();
  const notesAsUrl =
    rawNotes !== "" && !/\s/u.test(rawNotes)
      ? sanitizePublicHttpsUrl(rawNotes)
      : undefined;
  if (notesAsUrl !== undefined)
    addLink(ctx.links, "changelog", "Release Notes", notesAsUrl);
  return {
    githubRepo:
      ctx.parseRepoUrlToOwnerRepo(repoAttr) ??
      ctx.parseRepoUrlToOwnerRepo(projectUrl) ??
      ctx.parseRepoUrlToOwnerRepo(notesAsUrl),
    homepageUrl: sanitizePublicHttpsUrl(projectUrl),
    changelogUrl: notesAsUrl,
    embeddedNotes:
      rawNotes !== "" && notesAsUrl === undefined ? rawNotes : undefined,
    registryUrl,
  };
}

async function lookupArtifactHub(
  ctx: LookupContext,
  repoName: string,
  chartName: string,
): Promise<PartialRegistryResult> {
  const apiUrl = `https://artifacthub.io/api/v1/packages/helm/${encodeURIComponent(repoName)}/${encodeURIComponent(chartName)}`;
  const doc = await fetchJsonWithAttempt(
    ctx,
    "artifacthub",
    apiUrl,
    ArtifactHubSchema,
  );
  if (doc === undefined) return {};
  const registryUrl = `https://artifacthub.io/packages/helm/${encodeURIComponent(repoName)}/${encodeURIComponent(chartName)}`;
  addLink(ctx.links, "registry", "Artifact Hub", registryUrl);
  let githubRepo =
    ctx.parseRepoUrlToOwnerRepo(doc.home_url ?? undefined) ??
    ctx.parseRepoUrlToOwnerRepo(doc.repository?.url);
  for (const link of doc.links ?? [])
    githubRepo ??= ctx.parseRepoUrlToOwnerRepo(link.url);
  return {
    githubRepo,
    homepageUrl: sanitizePublicHttpsUrl(doc.home_url ?? undefined),
    registryUrl,
  };
}

async function lookupHelmOci(
  ctx: LookupContext,
  basePath: string,
  chartName: string,
  hasDirect: boolean,
): Promise<PartialRegistryResult> {
  if (basePath.startsWith("registry.k8s.io/")) {
    const project =
      basePath.slice("registry.k8s.io/".length).split("/")[0] ?? "";
    if (hasDirect || project === "") return {};
    const verified = await verifyGithubRepo(
      ctx,
      { owner: "kubernetes-sigs", name: project },
      "helm-github-verify",
    );
    return verified === undefined
      ? {}
      : {
          githubRepo: verified.repo,
          homepageUrl: verified.homepage,
          repoInfoVerified: true,
        };
  }
  const parsed = parseDockerImageRef(basePath, ctx.splitOwnerRepo);
  if (parsed.registryLabel !== undefined)
    addLink(ctx.links, "registry", parsed.registryLabel, parsed.registryUrl);
  const candidateRepo =
    parsed.inferredRepo ??
    ctx.splitOwnerRepo(`${basePath.split("/")[1] ?? ""}/${chartName}`);
  if (hasDirect || candidateRepo === undefined)
    return { registryUrl: parsed.registryUrl };
  const verified = await verifyGithubRepo(
    ctx,
    candidateRepo,
    "helm-github-verify",
  );
  return verified === undefined
    ? { registryUrl: parsed.registryUrl }
    : {
        githubRepo: verified.repo,
        homepageUrl: verified.homepage,
        registryUrl: parsed.registryUrl,
        repoInfoVerified: true,
      };
}

export async function lookupHelmMetadata(
  ctx: LookupContext,
  hasDirect: boolean,
): Promise<PartialRegistryResult> {
  const trimmed = ctx.packageName.trim().replace(/^oci:\/\//iu, "");
  const chartsMatch = /^(.+?)\/charts\/([^/]+)$/iu.exec(trimmed);
  const basePath = chartsMatch?.[1] ?? trimmed;
  const chartName = chartsMatch?.[2] ?? trimmed.split("/").at(-1) ?? trimmed;
  if (
    basePath.startsWith("registry.k8s.io/") ||
    basePath.startsWith("ghcr.io/") ||
    basePath.startsWith("quay.io/")
  ) {
    return await lookupHelmOci(ctx, basePath, chartName, hasDirect);
  }
  const [repoName, chart] = basePath.split("/").filter(Boolean);
  return !hasDirect &&
    repoName !== undefined &&
    chart !== undefined &&
    !repoName.includes(".")
    ? await lookupArtifactHub(ctx, repoName, chart)
    : {};
}
