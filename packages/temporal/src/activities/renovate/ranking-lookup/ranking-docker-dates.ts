import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { mapWithBoundedConcurrency } from "#activities/ops/renovate-delta/changelog-fetcher.ts";
import {
  ReportSchema,
  type Dependency,
  type LookupUpdate,
} from "./ranking-report-schema.ts";

const DOCKER_HUB = "docker.io";
const CONCURRENCY = 2;
const MAX_RETRY_DELAY_MS = 90_000;
const DEFAULT_RETRY_DELAY_MS = 60_000;

// Publishers that push the same manifests to Docker Hub as to the registry the
// repository pins. Those registries expose no anonymous publication date. A
// date is used only when the Docker Hub digest equals the proposed digest, so a
// wrong entry here leaves a target undated instead of misdating it.
const DOCKER_HUB_MIRRORS: readonly (readonly [RegExp, string])[] = [
  [/^ghcr\.io\/(linuxserver\/[\w.-]+)$/u, "$1"],
  [/^ghcr\.io\/tailscale\/tailscale$/u, "tailscale/tailscale"],
  [/^ghcr\.io\/koush\/scrypted$/u, "koush/scrypted"],
  [/^ghcr\.io\/maintainerr\/maintainerr$/u, "maintainerr/maintainerr"],
  [
    /^ghcr\.io\/jkroepke\/kube-webhook-certgen$/u,
    "jkroepke/kube-webhook-certgen",
  ],
  [/^ghcr\.io\/oliver006\/redis_exporter$/u, "oliver006/redis_exporter"],
  [/^quay\.io\/kiwigrid\/k8s-sidecar$/u, "kiwigrid/k8s-sidecar"],
  [/^ghcr\.io\/recyclarr\/recyclarr$/u, "recyclarr/recyclarr"],
  [
    /^ghcr\.io\/home-assistant\/home-assistant$/u,
    "homeassistant/home-assistant",
  ],
  [/^public\.ecr\.aws\/aws-cli\/aws-cli$/u, "amazon/aws-cli"],
];

const HubTagSchema = z.object({
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  tag_last_pushed: z.iso.datetime(),
});
type HubTag = z.infer<typeof HubTagSchema>;
type HubLookup = HubTag | "missing" | "failed";
type ReadUrl = (url: string, init?: RequestInit) => Promise<Response>;

function imageReference(dependency: Dependency): string | undefined {
  const name = dependency.packageName ?? dependency.depName;
  if (name === undefined || name === "") return undefined;
  const [host = "", ...rest] = name.split("/");
  if (rest.length > 0 && /[.:]|^localhost$/u.test(host)) return name;
  const registries = dependency.registryUrls ?? [];
  if (registries.length > 1) return undefined;
  const registry = (registries[0] ?? DOCKER_HUB)
    .replace(/^https?:\/\//u, "")
    .replace(/\/+$/u, "");
  return `${registry}/${name}`;
}

/** The Docker Hub repository that can date this image, if there is one. */
export function dockerHubRepository(
  dependency: Dependency,
): string | undefined {
  const image = imageReference(dependency)?.toLowerCase();
  if (image === undefined) return undefined;
  const [host, ...path] = image.split("/");
  const repository =
    host === DOCKER_HUB || host === "index.docker.io"
      ? path.length === 1
        ? `library/${path.join("/")}`
        : path.join("/")
      : DOCKER_HUB_MIRRORS.flatMap(([pattern, target]) =>
          pattern.test(image) ? [image.replace(pattern, target)] : [],
        )[0];
  return repository !== undefined &&
    /^[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*$/u.test(repository)
    ? repository
    : undefined;
}

function retryDelayMs(headers: Headers, now: number): number {
  const after = headers.get("retry-after");
  const reset = headers.get("x-ratelimit-reset");
  const seconds = Number(after ?? Number.NaN);
  const delay = Number.isFinite(seconds)
    ? seconds * 1000
    : reset === null
      ? DEFAULT_RETRY_DELAY_MS
      : Number(reset) * 1000 - now;
  return Number.isFinite(delay)
    ? Math.min(Math.max(delay, 0), MAX_RETRY_DELAY_MS)
    : DEFAULT_RETRY_DELAY_MS;
}

// Requests are deliberately anonymous: Docker Hub locks the account CI also
// uses after repeated failed logins (Tracker AI-734), and tag metadata of
// public images needs no login.
function hubTagReader(fetchImpl: ReadUrl, signal: AbortSignal | undefined) {
  let resumeAt = 0;
  let exhausted = false;
  const request = async (url: string): Promise<Response | undefined> => {
    const wait = resumeAt - Date.now();
    if (wait > 0) await sleep(wait, undefined, { signal });
    // Another lane may have exhausted the quota while this one waited.
    if (exhausted) return undefined;
    const timeout = AbortSignal.timeout(15_000);
    return await fetchImpl(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "renovate-release-age-check",
      },
      redirect: "error",
      signal:
        signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    });
  };
  return async (repository: string, tag: string): Promise<HubLookup> => {
    const url = `https://hub.docker.com/v2/repositories/${repository}/tags/${encodeURIComponent(tag)}`;
    try {
      let response = await request(url);
      if (response?.status === 429) {
        const now = Date.now();
        resumeAt = Math.max(
          resumeAt,
          now + retryDelayMs(response.headers, now),
        );
        response = await request(url);
        if (response?.status === 429) exhausted = true;
      }
      if (response?.status === 404) return "missing";
      if (response?.ok !== true) return "failed";
      return HubTagSchema.parse(await response.json());
    } catch {
      signal?.throwIfAborted();
      return "failed";
    }
  };
}

type UndatedUpdate = {
  readonly update: LookupUpdate;
  readonly repository: string;
  readonly tag: string;
};

function undatedUpdates(dependency: Dependency): UndatedUpdate[] {
  if (dependency.datasource !== "docker") return [];
  const repository = dockerHubRepository(dependency);
  if (repository === undefined) return [];
  return (dependency.updates ?? []).flatMap((update) => {
    const tag = update.newValue ?? update.newVersion;
    return tag != null &&
      update.releaseTimestamp == null &&
      update.newDigest != null &&
      update.newName == null &&
      /^\w[\w.-]{0,127}$/u.test(tag)
      ? [{ update, repository, tag }]
      : [];
  });
}

/**
 * Renovate leaves Docker digest updates undated, along with version updates
 * whenever it falls back from Docker Hub's tag listing to the registry API.
 * Date those updates from Docker Hub, but only while the tag still names the
 * exact proposed digest. The tag's last push is then no earlier than the
 * digest's publication, so the result can overstate its youth, never its age.
 * Every other update stays undated and therefore ineligible.
 */
export async function dateDockerUpdates(
  raw: unknown,
  rawConfig: unknown,
  options: { fetchImpl?: ReadUrl; signal?: AbortSignal | undefined } = {},
): Promise<{ report: unknown; warnings: string[] }> {
  const report = ReportSchema.parse(raw);
  const undated = Object.values(report.repositories)
    .flatMap(({ packageFiles }) => Object.values(packageFiles).flat())
    .flatMap(({ deps }) => deps.flatMap((item) => undatedUpdates(item)));
  const tags = new Map(
    undated.map(({ repository, tag }) => [
      `${repository}:${tag}`,
      { repository, tag },
    ]),
  );
  const read = hubTagReader(options.fetchImpl ?? fetch, options.signal);
  const lookups = new Map(
    await mapWithBoundedConcurrency(
      [...tags],
      CONCURRENCY,
      async ([key, { repository, tag }]) =>
        [key, await read(repository, tag)] as const,
    ),
  );
  // Under the repository policy a missing timestamp is what makes Renovate
  // report pending checks here. Merge confidence is the only other cause.
  const onlyAgeGated = !JSON.stringify(rawConfig).includes(
    '"minimumConfidence"',
  );
  for (const { update, repository, tag } of undated) {
    const found = lookups.get(`${repository}:${tag}`);
    if (typeof found !== "object" || found.digest !== update.newDigest)
      continue;
    update.releaseTimestamp = found.tag_last_pushed;
    if (onlyAgeGated) update.pendingChecks = false;
  }
  const failed = [...lookups].flatMap(([key, found]) =>
    found === "failed" ? [key] : [],
  );
  return {
    report,
    warnings:
      failed.length === 0
        ? []
        : [
            `Docker Hub publication dates could not be read for ${failed.sort().join(", ")}.`,
          ],
  };
}
