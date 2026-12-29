import {
  loadUpdatesCatalog,
  type ReleaseUpdate,
  type UpdatesCatalog,
  UPDATES_JSON_PATH,
} from "./schema.ts";
import { renderDiscordUpdate } from "./render.ts";

export type CheckIssue = {
  releaseId: string;
  gate: "media" | "url" | "discord-length" | "review";
  message: string;
};

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; headers: Headers }>;

async function verifyUrl(
  url: string,
  expectedMediaType: "image" | "video" | "any",
  fetchFn: FetchLike,
): Promise<string | undefined> {
  const response = await fetchFn(url, { method: "HEAD", redirect: "follow" });
  if (!response.ok) {
    return `URL ${url} returned HTTP ${String(response.status)}`;
  }
  if (expectedMediaType !== "any") {
    const contentType = (
      response.headers.get("content-type") ?? ""
    ).toLowerCase();
    const expectedPrefix = `${expectedMediaType}/`;
    if (!contentType.startsWith(expectedPrefix)) {
      return `Media URL ${url} returned Content-Type "${contentType || "missing"}", expected ${expectedPrefix}*`;
    }
  }
  return undefined;
}

export async function checkRelease(
  release: ReleaseUpdate,
  options: {
    checkUrls?: boolean | undefined;
    fetchFn?: FetchLike | undefined;
  } = {},
): Promise<CheckIssue[]> {
  const issues: CheckIssue[] = [];
  const fetchFn: FetchLike = options.fetchFn ?? fetch;

  const discordBody = renderDiscordUpdate(release);
  if (discordBody.length > 2000) {
    issues.push({
      releaseId: release.meta.id,
      gate: "discord-length",
      message: `Rendered Discord update is ${String(discordBody.length)} chars (limit 2000); shorten bullets or sub-bullets`,
    });
  }

  if (options.checkUrls === true) {
    const pageError = await verifyUrl(release.meta.url, "any", fetchFn);
    if (pageError !== undefined) {
      issues.push({
        releaseId: release.meta.id,
        gate: "url",
        message: pageError,
      });
    }
    for (const item of release.content.media) {
      const mediaError = await verifyUrl(item.url, item.type, fetchFn);
      if (mediaError !== undefined) {
        issues.push({
          releaseId: release.meta.id,
          gate: "media",
          message: mediaError,
        });
      }
    }
  }

  return issues;
}

export async function checkCatalog(
  catalog: UpdatesCatalog,
  options: {
    releaseId?: string | undefined;
    checkUrls?: boolean | undefined;
    fetchFn?: FetchLike | undefined;
  } = {},
): Promise<CheckIssue[]> {
  const targets =
    options.releaseId === undefined
      ? catalog.releases
      : catalog.releases.filter((item) => item.meta.id === options.releaseId);

  if (options.releaseId !== undefined && targets.length === 0) {
    return [
      {
        releaseId: options.releaseId,
        gate: "review",
        message: `Release "${options.releaseId}" not found in updates.yml`,
      },
    ];
  }

  const allIssues: CheckIssue[] = [];
  for (const release of targets) {
    const issues = await checkRelease(release, options);
    allIssues.push(...issues);
  }
  return allIssues;
}

export async function runCheckCli(args: readonly string[]): Promise<void> {
  const checkUrls = args.includes("--check-urls");
  const releaseId = args.find((arg) => !arg.startsWith("--"));

  const catalog = await loadUpdatesCatalog(UPDATES_JSON_PATH);
  const issues = await checkCatalog(catalog, { releaseId, checkUrls });
  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`[${issue.releaseId}] (${issue.gate}) ${issue.message}`);
    }
    process.exit(1);
  }
  const scope = releaseId ?? `${String(catalog.releases.length)} releases`;
  process.stdout.write(
    `updates.json passed all release gates (${scope}${checkUrls ? ", URLs verified HTTP 200" : ""}).\n`,
  );
}
