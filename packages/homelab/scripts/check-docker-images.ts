#!/usr/bin/env bun
/**
 * Docker Image Digest Existence Checker
 *
 * Verifies that all managed Docker image digests in `@shepherdjerred/version-catalog`
 * actually exist in their upstream registries. Uses the OCI / Docker Registry
 * HTTP API v2.
 *
 * Usage: bun run scripts/check-docker-images.ts
 *
 * Exit codes:
 *   0 - All checks passed
 *   1 - One or more digests not found
 */

import rawCatalog from "@shepherdjerred/version-catalog/catalog.json";
import {
  parseVersionCatalog,
  type VersionCatalog,
} from "@shepherdjerred/version-catalog";
import { z } from "zod";

const MAX_CONCURRENCY = 5;
const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 1000;

export type RegistryAuthConfig = {
  tokenUrl?: string;
  service?: string;
  apiBase: string;
};

// Registry API and token endpoints
const REGISTRY_AUTH: Readonly<Record<string, RegistryAuthConfig>> = {
  "docker.io": {
    tokenUrl: "https://auth.docker.io/token",
    service: "registry.docker.io",
    apiBase: "https://registry-1.docker.io",
  },
  "ghcr.io": {
    tokenUrl: "https://ghcr.io/token",
    service: "ghcr.io",
    apiBase: "https://ghcr.io",
  },
  "quay.io": {
    tokenUrl: "https://quay.io/v2/auth",
    service: "quay.io",
    apiBase: "https://quay.io",
  },
  "registry.k8s.io": {
    apiBase: "https://registry.k8s.io",
  },
  "factory.talos.dev": {
    apiBase: "https://factory.talos.dev",
  },
};

const TokenResponseSchema = z.object({
  token: z.string().optional(),
});

export type DockerCatalogEntry = {
  key: string;
  value: string;
  registryUrl: string;
  packageName?: string;
  isManaged: boolean;
};

export type ParsedImageRef = {
  registry: string;
  repository: string;
  digest: string;
};

export type CheckResult = {
  key: string;
  status: "ok" | "fail" | "skip";
  message: string;
};

export function extractDockerEntries(
  catalog: VersionCatalog = parseVersionCatalog(rawCatalog),
): DockerCatalogEntry[] {
  const entries: DockerCatalogEntry[] = [];
  for (const entry of catalog.entries) {
    if (entry.artifactType !== "image") continue;
    if (!entry.value.includes("@sha256:")) continue;
    const isManaged = entry.management.managed;
    const registryUrl = isManaged ? (entry.management.registryUrl ?? "") : "";
    const packageName = isManaged ? entry.management.packageName : undefined;
    entries.push({
      key: entry.name,
      value: entry.value,
      registryUrl,
      ...(packageName === undefined ? {} : { packageName }),
      isManaged,
    });
  }
  return entries;
}

export function getRegistryInfo(
  registryUrl: string,
): RegistryAuthConfig | undefined {
  const normalized = registryUrl
    .replace(/^https?:\/\//u, "")
    .replace(/\/$/u, "");

  for (const [key, info] of Object.entries(REGISTRY_AUTH)) {
    if (normalized === key || normalized.startsWith(`${key}/`)) {
      return info;
    }
  }

  return undefined;
}

export function parseImageRef(
  entry: DockerCatalogEntry,
): ParsedImageRef | undefined {
  const digestMatch = /@sha256:([a-f0-9]{64})$/u.exec(entry.value);
  const digest = digestMatch?.[1];
  if (digest === undefined) return undefined;

  const registryInfo = getRegistryInfo(entry.registryUrl);
  if (!registryInfo) return undefined;

  const normalized = entry.registryUrl
    .replace(/^https?:\/\//u, "")
    .replace(/\/$/u, "");
  let baseRegistry = "";
  for (const registryKey of Object.keys(REGISTRY_AUTH)) {
    if (
      normalized === registryKey ||
      normalized.startsWith(`${registryKey}/`)
    ) {
      baseRegistry = registryKey;
      break;
    }
  }
  const subPath =
    baseRegistry && normalized.length > baseRegistry.length
      ? normalized.slice(baseRegistry.length + 1)
      : "";
  const rawRepositoryBase = entry.packageName ?? entry.key;
  const repositoryBase =
    baseRegistry && rawRepositoryBase.startsWith(`${baseRegistry}/`)
      ? rawRepositoryBase.slice(baseRegistry.length + 1)
      : rawRepositoryBase;
  let repository = subPath ? `${subPath}/${repositoryBase}` : repositoryBase;
  if (baseRegistry === "docker.io" && !repository.includes("/")) {
    repository = `library/${repository}`;
  }

  return {
    registry: normalized,
    repository,
    digest,
  };
}

type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "statusText" | "json">>;

async function getAuthToken(
  registryInfo: RegistryAuthConfig,
  repository: string,
  fetchFn: FetchLike,
): Promise<string | undefined> {
  if (
    registryInfo.tokenUrl === undefined ||
    registryInfo.service === undefined
  ) {
    return undefined;
  }
  const url = `${registryInfo.tokenUrl}?scope=repository:${repository}:pull&service=${registryInfo.service}`;
  const response = await fetchFn(url);
  if (!response.ok) return undefined;

  const parsed = TokenResponseSchema.safeParse(await response.json());
  return parsed.success ? parsed.data.token : undefined;
}

const MANIFEST_ACCEPT_HEADER = [
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.oci.image.index.v1+json",
].join(", ");

async function probeManifestOnce(
  entryKey: string,
  imageRef: ParsedImageRef,
  registryInfo: RegistryAuthConfig,
  fetchFn: FetchLike,
): Promise<CheckResult | "retry"> {
  const headers: Record<string, string> = { Accept: MANIFEST_ACCEPT_HEADER };
  if (registryInfo.tokenUrl !== undefined) {
    const token = await getAuthToken(
      registryInfo,
      imageRef.repository,
      fetchFn,
    );
    if (token === undefined || token === "") {
      return {
        key: entryKey,
        status: "fail",
        message: "failed to get auth token",
      };
    }
    headers["Authorization"] = `Bearer ${token}`;
  }

  const manifestUrl = `${registryInfo.apiBase}/v2/${imageRef.repository}/manifests/sha256:${imageRef.digest}`;
  const response = await fetchFn(manifestUrl, {
    method: "HEAD",
    headers,
  });

  if (response.ok) {
    return {
      key: entryKey,
      status: "ok",
      message: `sha256:${imageRef.digest.slice(0, 12)}...`,
    };
  }
  if (response.status === 429) {
    return "retry";
  }
  return {
    key: entryKey,
    status: "fail",
    message: `HTTP ${String(response.status)}: ${response.statusText}`,
  };
}

export async function checkDigestExists(
  entry: DockerCatalogEntry,
  options: {
    fetchFn?: FetchLike;
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
): Promise<CheckResult> {
  const fetchFn: FetchLike = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? ((ms: number) => Bun.sleep(ms));

  if (!entry.isManaged) {
    return {
      key: entry.key,
      status: "skip",
      message: "not managed by renovate",
    };
  }

  const imageRef = parseImageRef(entry);
  const registryInfo = getRegistryInfo(entry.registryUrl);
  if (imageRef === undefined || registryInfo === undefined) {
    return {
      key: entry.key,
      status: "skip",
      message: `unknown registry or digest format: ${entry.registryUrl}`,
    };
  }

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const outcome = await probeManifestOnce(
        entry.key,
        imageRef,
        registryInfo,
        fetchFn,
      );
      if (outcome !== "retry") return outcome;
      const backoff = INITIAL_BACKOFF_MS * Math.pow(2, attempt);
      console.warn(
        `  [RATE LIMITED] ${entry.key} — retrying in ${String(backoff)}ms`,
      );
      await sleepFn(backoff);
    } catch (error) {
      if (attempt === MAX_RETRIES - 1) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          key: entry.key,
          status: "fail",
          message: `network error: ${msg}`,
        };
      }
      await sleepFn(INITIAL_BACKOFF_MS * Math.pow(2, attempt));
    }
  }

  return {
    key: entry.key,
    status: "fail",
    message: "max retries exceeded",
  };
}

async function main() {
  const entries = extractDockerEntries();
  if (entries.length === 0) {
    console.error("No Docker image digests found in version catalog.");
    process.exit(1);
  }
  console.log(`Checking ${String(entries.length)} Docker image digests...\n`);

  const results: CheckResult[] = [];

  for (let i = 0; i < entries.length; i += MAX_CONCURRENCY) {
    const batch = entries.slice(i, i + MAX_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map((entry) => checkDigestExists(entry)),
    );
    results.push(...batchResults);
  }

  const ok = results.filter((r) => r.status === "ok");
  const fail = results.filter((r) => r.status === "fail");
  const skip = results.filter((r) => r.status === "skip");

  for (const r of results) {
    const icon =
      r.status === "ok" ? "[OK]  " : r.status === "fail" ? "[FAIL]" : "[SKIP]";
    console.log(`${icon} ${r.key} — ${r.message}`);
  }

  console.log(
    `\nResults: ${String(ok.length)} OK, ${String(fail.length)} FAIL, ${String(skip.length)} SKIP`,
  );

  if (fail.length > 0) {
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
