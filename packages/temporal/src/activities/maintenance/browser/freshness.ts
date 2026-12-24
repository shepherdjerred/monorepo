import { z } from "zod";

const CHROME_VERSIONS_URL =
  "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json";
const UBOL_LATEST_RELEASE_URL =
  "https://api.github.com/repos/uBlockOrigin/uBOL-home/releases/latest";

const ChromeVersionsSchema = z.object({
  channels: z.object({
    Stable: z.object({
      version: z.string().min(1),
    }),
  }),
});

const GithubReleaseSchema = z.object({
  tag_name: z.string().min(1),
});

const DoctorResponseSchema = z.object({
  result: z.object({
    data: z.object({
      ok: z.boolean(),
      chromiumVersion: z.string().nullable(),
    }),
  }),
});

export type BrowserFreshnessReport = {
  readonly ok: boolean;
  readonly latestChromeStable: string;
  readonly clusterChromiumVersion: string | null;
  readonly chromeMilestoneLag: number | null;
  readonly ubolLatestVersion: string;
  readonly clusterDoctorOk: boolean | null;
  readonly notes: readonly string[];
};

function majorVersion(version: string): number | null {
  const first = version.split(".")[0];
  if (first === undefined) return null;
  const parsed = Number.parseInt(first, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchClusterDoctor(
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<{ readonly ok: boolean; readonly chromiumVersion: string | null }> {
  const url = `${baseUrl.replace(/\/+$/u, "")}/trpc/doctor`;
  const response = await fetchFn(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return { ok: false, chromiumVersion: null };
  const parsed = DoctorResponseSchema.safeParse(await response.json());
  return parsed.success
    ? parsed.data.result.data
    : { ok: false, chromiumVersion: null };
}

async function evaluateClusterStatus(options: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly latestChromeStable: string;
  readonly fetchFn: typeof fetch;
}): Promise<{
  readonly clusterDoctorOk: boolean | null;
  readonly clusterChromiumVersion: string | null;
  readonly chromeMilestoneLag: number | null;
  readonly notes: readonly string[];
}> {
  const clusterUrl = options.env["BROWSER_INTERNAL_URL"]?.trim() ?? "";
  const clusterToken = options.env["BROWSER_TOKEN_TEMPORAL"]?.trim() ?? "";
  if (clusterUrl === "" || clusterToken === "") {
    return {
      clusterDoctorOk: null,
      clusterChromiumVersion: null,
      chromeMilestoneLag: null,
      notes: [
        "Cluster browser endpoint not configured; checked upstream only.",
      ],
    };
  }
  const notes: string[] = [];
  const doctor = await fetchClusterDoctor(
    clusterUrl,
    clusterToken,
    options.fetchFn,
  );
  if (!doctor.ok) {
    notes.push("Cluster browser doctor check reported unhealthy status.");
  }
  const latestMajor = majorVersion(options.latestChromeStable);
  const clusterVersion = doctor.chromiumVersion;
  const clusterMajor =
    clusterVersion === null ? null : majorVersion(clusterVersion);
  const chromeMilestoneLag =
    latestMajor !== null && clusterMajor !== null
      ? Math.max(0, latestMajor - clusterMajor)
      : null;
  if (
    clusterVersion !== null &&
    chromeMilestoneLag !== null &&
    chromeMilestoneLag >= 2
  ) {
    notes.push(
      `Cluster Chromium ${clusterVersion} lags stable ${options.latestChromeStable} by ${String(chromeMilestoneLag)} milestones.`,
    );
  }
  return {
    clusterDoctorOk: doctor.ok,
    clusterChromiumVersion: clusterVersion,
    chromeMilestoneLag,
    notes,
  };
}

export async function checkBrowserFreshness(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchFn?: typeof fetch;
}): Promise<BrowserFreshnessReport> {
  const env = options?.env ?? Bun.env;
  const fetchFn = options?.fetchFn ?? fetch;

  const [chromeRes, ubolRes] = await Promise.all([
    fetchFn(CHROME_VERSIONS_URL, { signal: AbortSignal.timeout(15_000) }),
    fetchFn(UBOL_LATEST_RELEASE_URL, {
      headers: { accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(15_000),
    }),
  ]);
  if (!chromeRes.ok) {
    throw new Error(
      `Chrome for Testing version lookup failed (HTTP ${String(chromeRes.status)})`,
    );
  }
  if (!ubolRes.ok) {
    throw new Error(
      `uBOL latest release lookup failed (HTTP ${String(ubolRes.status)})`,
    );
  }

  const latestChromeStable = ChromeVersionsSchema.parse(await chromeRes.json())
    .channels.Stable.version;
  const ubolLatestVersion = GithubReleaseSchema.parse(
    await ubolRes.json(),
  ).tag_name.replace(/^uBOLite_/u, "");

  const cluster = await evaluateClusterStatus({
    env,
    latestChromeStable,
    fetchFn,
  });
  const ok =
    (cluster.clusterDoctorOk === null || cluster.clusterDoctorOk) &&
    (cluster.chromeMilestoneLag === null || cluster.chromeMilestoneLag < 2);

  return {
    ok,
    latestChromeStable,
    clusterChromiumVersion: cluster.clusterChromiumVersion,
    chromeMilestoneLag: cluster.chromeMilestoneLag,
    ubolLatestVersion,
    clusterDoctorOk: cluster.clusterDoctorOk,
    notes: cluster.notes,
  };
}

export const browserFreshnessActivities = { checkBrowserFreshness };
export type BrowserFreshnessActivities = typeof browserFreshnessActivities;
