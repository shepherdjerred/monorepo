export type GithubDownloadDeps = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

export type GithubDownloadResult =
  | {
      readonly status: "ready";
      readonly detail: string;
    }
  | {
      readonly status:
        | "missing"
        | "unauthenticated"
        | "forbidden"
        | "rate-limited"
        | "error";
      readonly detail: string;
      readonly remediation: string;
    };

const PROBE_TIMEOUT_MS = 10_000;
const GITHUB_METADATA_URL =
  "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest";

function githubFailureStatus(
  status: number,
  remaining: string | null,
): Exclude<GithubDownloadResult["status"], "ready" | "missing"> {
  if (status === 401) return "unauthenticated";
  if (status === 429 || (status === 403 && remaining === "0")) {
    return "rate-limited";
  }
  return status === 403 ? "forbidden" : "error";
}

export async function checkGithubDownloadCredentials(
  deps: GithubDownloadDeps = {},
): Promise<GithubDownloadResult> {
  const env = deps.env ?? Bun.env;
  const token = env["GITHUB_DOWNLOAD_TOKEN"]?.trim();
  const remediation =
    "Supply a download-only GITHUB_DOWNLOAD_TOKEN through the configured credential manager.";
  if (token === undefined || token === "") {
    return {
      status: "missing",
      detail: "No scoped GitHub download credential was supplied.",
      remediation,
    };
  }

  try {
    const response = await (deps.fetch ?? fetch)(GITHUB_METADATA_URL, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
      },
      redirect: "error",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 200) {
      return {
        status: "ready",
        detail: "Scoped GitHub credential can read Python release metadata.",
      };
    }
    const status = githubFailureStatus(
      response.status,
      response.headers.get("x-ratelimit-remaining"),
    );
    return {
      status,
      detail: `GitHub release metadata returned HTTP ${response.status.toString()}.`,
      remediation:
        status === "rate-limited"
          ? "Wait for the scoped GitHub credential's rate limit to reset."
          : remediation,
    };
  } catch {
    return {
      status: "error",
      detail: "GitHub release metadata could not be reached.",
      remediation: "Check network access to api.github.com and retry.",
    };
  }
}
