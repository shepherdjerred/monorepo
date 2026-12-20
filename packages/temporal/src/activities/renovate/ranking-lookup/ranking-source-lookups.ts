import path from "node:path";
import { z } from "zod";
import {
  FullCatalogSchema,
  VERSION_CATALOG_PATH,
} from "#activities/remediation/version-catalog-schema.ts";
import { compareSemver } from "#activities/ops/renovate-delta/semver-utils.ts";
import type { RenovateSourceLookup } from "./ranking-report-schema.ts";

const CCTOOLS_FILE = "packages/macos-cross-compiler/Dockerfile";
const FACTORY = "https://factory.talos.dev";
const TALOS_SOURCE = "https://github.com/siderolabs/talos";
const TALOS_PACKAGE = "siderolabs/talos";
const MISE_FILE = ".mise.toml";
const DOTFILES_MISE_FILE =
  "packages/dotfiles/private_dot_config/mise/config.toml";
const namedGitPins = [
  ["apple-libtapi", "TBD_LIBRARY_COMMIT"],
  ["cctools-port", "CCTOOLS_COMMIT"],
] as const;
const talosNodes = ["liskov", "torvalds"] as const;
const releaseTag = /^v\d+\.\d+\.\d+$/u;
const digest = /^sha256:[a-f0-9]{64}$/u;
const ManifestAccept = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
].join(", ");

type ReadSource = (url: string, init?: RequestInit) => Promise<Response>;
type RequestHeaders = RequestInit["headers"];

function sourceReader(fetchImpl: ReadSource, signal?: AbortSignal): ReadSource {
  return async (url, init) => {
    const timeout = AbortSignal.timeout(15_000);
    const response = await fetchImpl(url, {
      ...init,
      signal:
        signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      redirect: "error",
    });
    if (!response.ok)
      throw new Error(
        `Upstream lookup returned HTTP ${String(response.status)}.`,
      );
    return response;
  };
}

const CommitSchema = z.object({
  sha: z.string().regex(/^[a-f0-9]{40}$/u),
  commit: z.object({ committer: z.object({ date: z.iso.datetime() }) }),
});
const ReleaseSchema = z.object({
  tag_name: z.string(),
  published_at: z.iso.datetime().nullable(),
  prerelease: z.boolean(),
  draft: z.boolean(),
});

async function jsonFrom<T>(
  read: ReadSource,
  url: string,
  schema: z.ZodType<T>,
  headers?: RequestHeaders,
): Promise<T> {
  const response = await read(
    url,
    headers === undefined ? undefined : { headers },
  );
  return schema.parse(await response.json());
}

async function readGitPins(
  dockerfile: string,
  read: ReadSource,
  headers: RequestHeaders,
  signal?: AbortSignal,
): Promise<RenovateSourceLookup[]> {
  return await Promise.all(
    namedGitPins.map(async ([name, argument]) => {
      const repo = `https://github.com/tpoechtrager/${name}`;
      const pinPattern = new RegExp(
        String.raw`^# renovate: datasource=git-refs depName=${name} packageName=${repo.replaceAll(".", String.raw`\.`)} ref=HEAD\r?\nARG ${argument}=([a-f0-9]{40})\r?$`,
        "mu",
      );
      const current = pinPattern.exec(dockerfile)?.[1];
      if (current === undefined)
        throw new Error(`Missing exact HEAD pin for ${name}.`);
      const declaration = {
        manager: "custom.regex",
        filePath: CCTOOLS_FILE,
        dependency: {
          depName: name,
          packageName: repo,
          datasource: "git-refs",
          sourceUrl: repo,
          currentValue: "HEAD",
          currentVersion: current,
          currentDigest: current,
        },
      };
      try {
        const head = await jsonFrom(
          read,
          `https://api.github.com/repos/tpoechtrager/${name}/commits/HEAD`,
          CommitSchema,
          headers,
        );
        return {
          ...declaration,
          dependency: {
            ...declaration.dependency,
            updates:
              head.sha === current
                ? []
                : [
                    {
                      branchName: "renovate/apple-cctools-sources",
                      updateType: "digest",
                      newValue: "HEAD",
                      newVersion: head.sha,
                      newDigest: head.sha,
                      releaseTimestamp: head.commit.committer.date,
                    },
                  ],
          },
        };
      } catch {
        signal?.throwIfAborted();
        return {
          ...declaration,
          dependency: { ...declaration.dependency, lookupFailed: true },
        };
      }
    }),
  );
}

function installerDeclaration(
  node: (typeof talosNodes)[number],
  catalog: z.infer<typeof FullCatalogSchema>,
  mirror: string,
) {
  const name = `siderolabs/installer-${node}`;
  const entry = catalog.entries.find((candidate) => candidate.name === name);
  const match = /^(v\d+\.\d+\.\d+)@(sha256:[a-f0-9]{64})$/u.exec(
    entry?.value ?? "",
  );
  if (
    entry === undefined ||
    match?.[1] === undefined ||
    match[2] === undefined ||
    !entry.management.managed ||
    entry.management.registryUrl !== FACTORY ||
    !/^metal-installer-secureboot\/[a-f0-9]{64}$/u.test(
      entry.management.packageName ?? "",
    ) ||
    entry.management.packageName === undefined
  )
    throw new Error(`Invalid Image Factory catalog pin for ${node}.`);
  const image = `image: factory.talos.dev/${entry.management.packageName}:${entry.value}`;
  if (!mirror.split(/\r?\n/u).some((line) => line.trim() === image))
    throw new Error(
      `Image Factory catalog and machine patch disagree for ${node}.`,
    );
  return {
    name,
    packageName: entry.management.packageName,
    currentValue: match[1],
    currentDigest: match[2],
  };
}

function compareTalosVersions(left: string, right: string): number {
  const order = compareSemver(left, right);
  if (order === undefined) throw new Error("Invalid stable Talos version.");
  return order;
}

function talosUpdateType(current: string, next: string) {
  const [currentMajor, currentMinor] = current.split(".");
  const [nextMajor, nextMinor] = next.split(".");
  if (currentMajor !== nextMajor) return "major";
  return currentMinor === nextMinor ? "patch" : "minor";
}

function talosReleaseDeclaration(
  catalog: z.infer<typeof FullCatalogSchema>,
  stable: readonly z.infer<typeof ReleaseSchema>[],
): RenovateSourceLookup {
  const entry = catalog.entries.find(({ name }) => name === TALOS_PACKAGE);
  if (
    entry?.artifactType !== "source" ||
    !entry.management.managed ||
    entry.management.datasource !== "github-releases" ||
    !/^v?\d+\.\d+\.\d+$/u.test(entry.value)
  )
    throw new Error("Invalid upstream Talos release pin.");
  const currentValue = entry.value;
  const withPrefix = currentValue.startsWith("v");
  const currentTag = withPrefix ? currentValue : `v${currentValue}`;
  const updates = stable
    .filter((release) => compareTalosVersions(release.tag_name, currentTag) > 0)
    .map((release) => {
      const tag = release.tag_name;
      const newValue = withPrefix ? tag : tag.slice(1);
      return {
        branchName: `image-factory/talos-${tag}`,
        updateType: talosUpdateType(currentTag, tag),
        newValue,
        newVersion: newValue,
        releaseTimestamp: release.published_at,
        sourceLookupFailed:
          release.published_at === null ? (true as const) : undefined,
      };
    });
  return {
    manager: "custom.regex",
    filePath: VERSION_CATALOG_PATH,
    dependency: {
      depName: TALOS_PACKAGE,
      packageName: TALOS_PACKAGE,
      datasource: "github-releases",
      sourceUrl: TALOS_SOURCE,
      versioning: entry.management.versioning,
      currentValue,
      currentVersion: currentValue,
      lookupFailed: !stable.some((release) => release.tag_name === currentTag),
      updates,
    },
  };
}

async function manifestDigest(
  read: ReadSource,
  repository: string,
  tag: string,
) {
  const response = await read(`${FACTORY}/v2/${repository}/manifests/${tag}`, {
    method: "HEAD",
    headers: { Accept: ManifestAccept },
  });
  return z
    .string()
    .regex(digest)
    .parse(response.headers.get("docker-content-digest"));
}

const machinePatch = (node: (typeof talosNodes)[number]) =>
  `packages/homelab/src/talos/${node}/patches/image.yaml`;

async function readTalosInstallers(input: {
  catalog: z.infer<typeof FullCatalogSchema>;
  mirrors: readonly string[];
  read: ReadSource;
  headers: RequestHeaders;
  signal: AbortSignal | undefined;
}): Promise<RenovateSourceLookup[]> {
  const { catalog, mirrors, read, headers, signal } = input;
  const installers = talosNodes.map((node, index) => ({
    node,
    ...installerDeclaration(node, catalog, mirrors[index] ?? ""),
  }));
  let published: z.infer<typeof ReleaseSchema>[];
  try {
    published = await jsonFrom(
      read,
      "https://api.github.com/repos/siderolabs/talos/releases?per_page=100",
      z.array(ReleaseSchema).min(1),
      headers,
    );
  } catch {
    signal?.throwIfAborted();
    published = [];
  }
  const stable = published.filter(
    (release) =>
      !release.draft &&
      !release.prerelease &&
      releaseTag.test(release.tag_name),
  );
  const complete = installers.every(({ currentValue }) =>
    stable.some((release) => release.tag_name === currentValue),
  );
  const lookups = await Promise.all(
    installers.map(async (installer) => {
      const { node, name, packageName, currentValue, currentDigest } =
        installer;
      const updates: NonNullable<
        RenovateSourceLookup["dependency"]["updates"]
      > = [];
      let lookupFailed = !complete;
      for (const release of stable) {
        const tag = release.tag_name;
        const timestamp = release.published_at;
        if (compareTalosVersions(tag, currentValue) <= 0) continue;
        const proposal = {
          branchName: `image-factory/talos-${tag}`,
          updateType: talosUpdateType(currentValue, tag),
          newValue: tag,
          newVersion: tag,
          releaseTimestamp: timestamp,
        };
        try {
          if (timestamp === null)
            throw new Error("Talos release has no publication timestamp.");
          updates.push({
            ...proposal,
            newDigest: await manifestDigest(read, packageName, tag),
          });
        } catch {
          signal?.throwIfAborted();
          updates.push({ ...proposal, sourceLookupFailed: true });
        }
      }
      try {
        if (
          (await manifestDigest(read, packageName, currentValue)) !==
          currentDigest
        )
          throw new Error(
            "Image Factory returned a different digest for the pinned manifest.",
          );
      } catch {
        signal?.throwIfAborted();
        lookupFailed = true;
      }
      const dependency = {
        depName: name,
        packageName,
        datasource: "docker",
        sourceUrl: TALOS_SOURCE,
        registryUrls: [FACTORY],
        versioning: "semver",
        currentValue,
        currentVersion: currentValue,
        currentDigest,
        lookupFailed,
        updates,
      };
      return [
        { manager: "custom.regex", filePath: VERSION_CATALOG_PATH, dependency },
        {
          manager: "custom.regex",
          filePath: machinePatch(node),
          replaces: "ghcr.io/siderolabs/installer",
          dependency,
        },
      ];
    }),
  );
  return [talosReleaseDeclaration(catalog, stable), ...lookups.flat()];
}

export async function readRenovateSourceLookups(input: {
  repoDir: string;
  githubToken: string;
  signal?: AbortSignal | undefined;
  fetchImpl?: ReadSource;
}): Promise<RenovateSourceLookup[]> {
  const { repoDir, githubToken, signal, fetchImpl = fetch } = input;
  const read = sourceReader(fetchImpl, signal);
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${githubToken}`,
  };
  const [dockerfile, catalogText, mise, dotfilesMise, ...mirrors] =
    await Promise.all([
      Bun.file(path.join(repoDir, CCTOOLS_FILE)).text(),
      Bun.file(path.join(repoDir, VERSION_CATALOG_PATH)).text(),
      Bun.file(path.join(repoDir, MISE_FILE)).text(),
      Bun.file(path.join(repoDir, DOTFILES_MISE_FILE)).text(),
      ...talosNodes.map((node) =>
        Bun.file(path.join(repoDir, machinePatch(node))).text(),
      ),
    ]);
  const [git, talos] = await Promise.all([
    readGitPins(dockerfile, read, headers, signal),
    readTalosInstallers({
      catalog: FullCatalogSchema.parse(JSON.parse(catalogText)),
      mirrors,
      read,
      headers,
      signal,
    }),
  ]);
  return [...git, ...talos, ...readScopedMiseDeclarations(mise, dotfilesMise)];
}

function readScopedMiseDeclarations(
  mise: string,
  dotfilesMise: string,
): RenovateSourceLookup[] {
  // When mise cannot infer a datasource, the lookup report omits currentValue.
  // Recover the declarations required by the exact rules from the scanned files.
  const lookups: RenovateSourceLookup[] = [];
  const dotnet = /^dotnet\s*=\s*"(\d+\.\d+\.\d+)"\s*$/mu.exec(mise)?.[1];
  if (dotnet !== undefined) {
    lookups.push({
      manager: "mise",
      filePath: MISE_FILE,
      dependency: {
        depName: "dotnet",
        currentValue: dotnet,
        skipReason: "unsupported-datasource",
      },
    });
  }
  if (/^java\s*=\s*"lts"\s*$/mu.test(dotfilesMise)) {
    lookups.push({
      manager: "mise",
      filePath: DOTFILES_MISE_FILE,
      dependency: {
        depName: "java",
        currentValue: "lts",
        skipReason: "unsupported-datasource",
      },
    });
  }
  return lookups;
}
