import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import nodePath from "node:path";
import { repoRoot } from "#lib/deployed/git.ts";
import {
  PSI_CATEGORIES,
  parseLighthouseReport,
  type LighthouseReportSummary,
  type LighthouseScores,
  type PsiCategory,
  type PsiStrategy,
} from "@shepherdjerred/ops-clients/web-insights/psi.ts";

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
] as const;

export type FileExistsFn = (path: string) => boolean | Promise<boolean>;

export type LocalLighthouseSpawnResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type LocalLighthouseSpawnFn = (
  command: string[],
  options: { env: Record<string, string | undefined> },
) => Promise<LocalLighthouseSpawnResult>;

export type RunLocalLighthouseOptions = {
  url: string;
  preset?: PsiStrategy | undefined;
  categories?: readonly PsiCategory[] | undefined;
  htmlOutPath?: string | undefined;
  chromePath?: string | undefined;
  lighthouseCliPath?: string | undefined;
  repoRootDir?: string | undefined;
  spawnImpl?: LocalLighthouseSpawnFn | undefined;
  env?: Record<string, string | undefined> | undefined;
  existsSyncImpl?: FileExistsFn | undefined;
};

export type LocalLighthouseResult = LighthouseReportSummary & {
  chromePath: string;
  htmlOutPath: string | null;
};

export type MinScoreThresholds = Partial<Record<PsiCategory, number>>;

export type MinScoreFailure = {
  category: PsiCategory;
  actual: number | null;
  required: number;
};

export type MinScoreEvaluation = {
  passed: boolean;
  failures: MinScoreFailure[];
};

const defaultFileExists: FileExistsFn = (path) => Bun.file(path).exists();

async function findPlaywrightHeadlessShell(
  home: string,
  existsSyncImpl: FileExistsFn,
): Promise<string | null> {
  const roots = [
    nodePath.join(home, "Library/Caches/ms-playwright"),
    nodePath.join(home, ".cache/ms-playwright"),
  ];
  const relativeBins = [
    "chrome-headless-shell-mac-arm64/chrome-headless-shell",
    "chrome-headless-shell-mac-x64/chrome-headless-shell",
    "chrome-headless-shell-linux64/chrome-headless-shell",
    "chrome-linux/headless_shell",
  ];
  for (const root of roots) {
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      continue;
    }
    const matching = entries
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .toSorted()
      .toReversed();
    for (const dir of matching) {
      for (const rel of relativeBins) {
        const candidate = nodePath.join(root, dir, rel);
        if (await existsSyncImpl(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

/** Locate a Chrome/Chromium executable from `CHROME_PATH`, Playwright cache, or standard OS paths. */
export async function detectChromePath(
  env: Record<string, string | undefined> = Bun.env,
  existsSyncImpl: FileExistsFn = defaultFileExists,
): Promise<string | null> {
  const explicit = env["CHROME_PATH"];
  if (
    explicit !== undefined &&
    explicit.length > 0 &&
    (await existsSyncImpl(explicit))
  ) {
    return explicit;
  }
  const home = env["HOME"] ?? homedir();
  if (home.length > 0) {
    const playwrightShell = await findPlaywrightHeadlessShell(
      home,
      existsSyncImpl,
    );
    if (playwrightShell !== null) {
      return playwrightShell;
    }
  }
  for (const candidate of CHROME_CANDIDATES) {
    if (await existsSyncImpl(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Locate the installed Lighthouse CLI entrypoint inside the monorepo. */
export async function resolveLighthouseCli(
  repoRootDir: string,
  existsSyncImpl: FileExistsFn = defaultFileExists,
): Promise<string> {
  const candidates = [
    nodePath.join(
      repoRootDir,
      "packages/toolkit/node_modules/lighthouse/cli/index.js",
    ),
    nodePath.join(repoRootDir, "packages/toolkit/node_modules/.bin/lighthouse"),
    nodePath.join(repoRootDir, "node_modules/lighthouse/cli/index.js"),
    nodePath.join(repoRootDir, "node_modules/.bin/lighthouse"),
  ];
  for (const candidate of candidates) {
    if (await existsSyncImpl(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Lighthouse CLI not found under ${repoRootDir}. Run \`bun install --frozen-lockfile\` at the repo root.`,
  );
}

/** Parse `--min-score performance=90,seo=95` into a typed threshold map. */
export function parseMinScores(raw: string): MinScoreThresholds {
  const thresholds: MinScoreThresholds = {};
  const entries = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (entries.length === 0) {
    throw new Error(
      `Invalid --min-score "${raw}": expected comma-separated category=score pairs (e.g. performance=90,seo=95).`,
    );
  }
  for (const entry of entries) {
    const eqIdx = entry.indexOf("=");
    if (eqIdx === -1) {
      throw new Error(
        `Invalid --min-score entry "${entry}": expected category=score (e.g. performance=90).`,
      );
    }
    const rawCategory = entry.slice(0, eqIdx).trim();
    const rawScore = entry.slice(eqIdx + 1).trim();
    const matched = PSI_CATEGORIES.find((cat) => cat === rawCategory);
    if (matched === undefined) {
      throw new Error(
        `Unknown --min-score category "${rawCategory}". Allowed: ${PSI_CATEGORIES.join(", ")}.`,
      );
    }
    const parsedScore = Number(rawScore);
    if (
      rawScore.length === 0 ||
      !Number.isFinite(parsedScore) ||
      parsedScore < 0 ||
      parsedScore > 100
    ) {
      throw new Error(
        `Invalid --min-score value for ${matched}: "${rawScore}". Expected a number between 0 and 100.`,
      );
    }
    thresholds[matched] = parsedScore;
  }
  return thresholds;
}

/** Evaluate Lighthouse scores against configured minimum score thresholds. */
export function evaluateMinScores(
  scores: LighthouseScores,
  thresholds: MinScoreThresholds,
): MinScoreEvaluation {
  const failures: MinScoreFailure[] = [];
  for (const category of PSI_CATEGORIES) {
    const required = thresholds[category];
    if (required === undefined) continue;
    const actual = scores[category] ?? null;
    if (actual === null || actual < required) {
      failures.push({ category, actual, required });
    }
  }
  return { passed: failures.length === 0, failures };
}

async function defaultSpawn(
  command: string[],
  options: { env: Record<string, string | undefined> },
): Promise<LocalLighthouseSpawnResult> {
  const envRecord: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.env)) {
    if (value !== undefined) {
      envRecord[key] = value;
    }
  }
  const proc = Bun.spawn(command, {
    env: envRecord,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function resolveJsonOutputPath(
  tmpBase: string,
  existsSyncImpl: FileExistsFn,
): Promise<string> {
  const candidates = [`${tmpBase}.report.json`, `${tmpBase}.json`, tmpBase];
  for (const candidate of candidates) {
    if (await existsSyncImpl(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Lighthouse finished without producing a JSON report at ${tmpBase}.report.json or ${tmpBase}.`,
  );
}

async function resolveHtmlOutputPath(
  tmpBase: string,
  existsSyncImpl: FileExistsFn,
): Promise<string | null> {
  const candidates = [`${tmpBase}.report.html`, `${tmpBase}.html`];
  for (const candidate of candidates) {
    if (await existsSyncImpl(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function runLocalLighthouse(
  options: RunLocalLighthouseOptions,
): Promise<LocalLighthouseResult> {
  const env = options.env ?? Bun.env;
  const existsSyncImpl = options.existsSyncImpl ?? defaultFileExists;
  const spawnImpl = options.spawnImpl ?? defaultSpawn;
  const preset: PsiStrategy = options.preset ?? "mobile";

  const chromePath =
    options.chromePath ?? (await detectChromePath(env, existsSyncImpl));
  if (chromePath === null) {
    throw new Error(
      "Could not find Chrome or Chromium. Install Google Chrome/Chromium or set CHROME_PATH.",
    );
  }

  let lighthouseCliPath = options.lighthouseCliPath;
  if (lighthouseCliPath === undefined) {
    const rootDir = options.repoRootDir ?? (await repoRoot());
    if (rootDir === null) {
      throw new Error(
        "Could not determine monorepo root to locate the local Lighthouse CLI.",
      );
    }
    lighthouseCliPath = await resolveLighthouseCli(rootDir, existsSyncImpl);
  }

  const tmpDir = await mkdtemp(nodePath.join(tmpdir(), "toolkit-lighthouse-"));
  const tmpBase = nodePath.join(tmpDir, "report");

  const args: string[] = [
    "node",
    lighthouseCliPath,
    options.url,
    "--output=json",
  ];
  if (options.htmlOutPath !== undefined) {
    args.push("--output=html");
  }
  args.push(
    `--output-path=${tmpBase}`,
    "--chrome-flags=--headless=new --no-sandbox --disable-gpu",
  );
  if (preset === "desktop") {
    args.push("--preset=desktop");
  }
  if (options.categories !== undefined && options.categories.length > 0) {
    args.push(`--only-categories=${options.categories.join(",")}`);
  }
  args.push("--quiet");

  try {
    const result = await spawnImpl(args, {
      env: { ...env, CHROME_PATH: chromePath },
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `Local Lighthouse exited with code ${String(result.exitCode)}:\n${result.stderr || result.stdout}`,
      );
    }

    const jsonPath = await resolveJsonOutputPath(tmpBase, existsSyncImpl);
    const rawReport: unknown = JSON.parse(await readFile(jsonPath, "utf8"));
    const summary = parseLighthouseReport(rawReport, options.url, preset);

    let savedHtmlPath: string | null = null;
    if (options.htmlOutPath !== undefined) {
      const producedHtml = await resolveHtmlOutputPath(tmpBase, existsSyncImpl);
      if (producedHtml === null) {
        throw new Error(
          `Lighthouse did not produce an HTML report for --html ${options.htmlOutPath}.`,
        );
      }
      await mkdir(nodePath.dirname(options.htmlOutPath), { recursive: true });
      await copyFile(producedHtml, options.htmlOutPath);
      savedHtmlPath = options.htmlOutPath;
    }

    return {
      ...summary,
      chromePath,
      htmlOutPath: savedHtmlPath,
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
