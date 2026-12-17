import { githubHeaders } from "@shepherdjerred/code-review/github-request";
import { z } from "zod";
import type { GitHubClient } from "#lib/ci/github.ts";
import { lookupExecutable } from "#lib/passthrough.ts";

const GitHubContentSchema = z.object({
  content: z.string(),
  encoding: z.literal("base64"),
});

function readLocalGitFile(
  repoRoot: string,
  sha: string,
  filePath: string,
): string | null {
  const git = lookupExecutable("git", Bun.env["PATH"]);
  if (git === null) {
    return null;
  }
  const result = Bun.spawnSync([git, "show", `${sha}:${filePath}`], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    return null;
  }
  const text = result.stdout.toString();
  return text.length > 0 ? text : null;
}

export async function readRepoFileAtRef(options: {
  readonly github: GitHubClient;
  readonly repoRoot: string;
  readonly sha: string;
  readonly filePath: string;
  readonly signal?: AbortSignal | undefined;
}): Promise<string | null> {
  options.signal?.throwIfAborted();
  const local = readLocalGitFile(
    options.repoRoot,
    options.sha,
    options.filePath,
  );
  if (local !== null) {
    return local;
  }
  try {
    const encodedPath = options.filePath
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    const url = new URL(
      `/repos/${options.github.repo}/contents/${encodedPath}?ref=${encodeURIComponent(options.sha)}`,
      "https://api.github.com",
    );
    const headers = {
      ...githubHeaders(options.github.token),
      Accept: "application/vnd.github.raw+json",
    };
    const response = await fetch(url, {
      headers,
      redirect: "error",
      signal:
        options.signal === undefined
          ? AbortSignal.timeout(30_000)
          : AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]),
    });
    if (!response.ok) {
      return null;
    }
    const text = await response.text();
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const parsed = GitHubContentSchema.safeParse(JSON.parse(text));
      if (parsed.success) {
        return Buffer.from(
          parsed.data.content.replaceAll(/\s+/gu, ""),
          "base64",
        ).toString("utf8");
      }
    }
    return text;
  } catch (error) {
    if (options.signal?.aborted === true) {
      throw error;
    }
    return null;
  }
}
