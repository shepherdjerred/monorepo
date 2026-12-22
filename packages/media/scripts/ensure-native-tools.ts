import { chmod, mkdir, readFile, rename, rm, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  acquireAdvisoryLock,
  dotnetRuntimeIdentifier,
  exeName,
  resolveLinkedToolPaths,
  resolveRegexOracleBinary,
  resolveVenvPaths,
} from "./native-tools-support.ts";

const mediaRoot = path.resolve(import.meta.dir, "..");
const repositoryRoot = path.resolve(mediaRoot, "..", "..");
const generatedBinDir = path.join(
  mediaRoot,
  "generated",
  "native-tools",
  "bin",
);
const regexOracleInputs = [
  "scripts/regex-oracle/RegexOracle.csproj",
  "scripts/regex-oracle/Program.cs",
  "scripts/regex-oracle/ProtocolValidator.cs",
  "src/automation/resolved-evidence/regex-protocol.schema.json",
] as const;
const subtitleBuildRequirements = "scripts/subtitle-build-requirements.txt";
const subtitleRequirements = "scripts/subtitle-requirements.txt";
const DotnetPinSchema = z.object({
  tools: z.object({ dotnet: z.string().min(1) }),
});

export async function verifyImageNativeToolsInputs(
  checkoutRoot: string,
  imageRoot: string,
): Promise<void> {
  if (!path.isAbsolute(imageRoot)) {
    throw new Error("MEDIA_NATIVE_TOOLS_IMAGE_ROOT must be an absolute path");
  }
  for (const input of [
    ...regexOracleInputs,
    subtitleBuildRequirements,
    subtitleRequirements,
  ]) {
    const relativePath = path.join("packages", "media", input);
    const displayPath = `packages/media/${input}`;
    const checkoutFile = path.join(checkoutRoot, relativePath);
    const imageFile = path.join(imageRoot, relativePath);
    if (
      !(await Bun.file(checkoutFile).exists()) ||
      !(await Bun.file(imageFile).exists())
    ) {
      throw new Error(`Missing media native tool image input: ${displayPath}`);
    }
    const [checkoutInput, imageInput] = await Promise.all([
      readFile(checkoutFile),
      readFile(imageFile),
    ]);
    if (!checkoutInput.equals(imageInput)) {
      throw new Error(`Media native tool image input differs: ${displayPath}`);
    }
  }

  const [checkoutMise, imageMise] = await Promise.all([
    Bun.file(path.join(checkoutRoot, ".mise.toml")).text(),
    Bun.file(path.join(imageRoot, ".mise.toml")).text(),
  ]);
  const checkoutDotnet = DotnetPinSchema.parse(Bun.TOML.parse(checkoutMise))
    .tools.dotnet;
  const imageDotnet = DotnetPinSchema.parse(Bun.TOML.parse(imageMise)).tools
    .dotnet;
  if (checkoutDotnet !== imageDotnet) {
    throw new Error("Media native tool image .NET pin differs: .mise.toml");
  }
}

function resolveCacheRoot(): string {
  const xdgCache = Bun.env["XDG_CACHE_HOME"]?.trim();
  const base =
    xdgCache !== undefined && xdgCache.length > 0
      ? xdgCache
      : path.join(homedir(), ".cache");
  return path.join(base, "media-native-tools");
}

async function resolvePinnedDotnet(): Promise<{
  readonly executable: string;
  readonly root: string;
}> {
  const mise = Bun.which("mise") ?? "mise";
  const result = Bun.spawnSync([mise, "where", "dotnet"], {
    cwd: repositoryRoot,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `mise where dotnet failed (${String(result.exitCode)}): ${result.stderr.toString().trim()}`,
    );
  }
  const root = result.stdout.toString().trim();
  const executable = path.join(root, exeName("dotnet"));
  if (!(await Bun.file(executable).exists())) {
    throw new Error(`Pinned .NET executable not found at ${executable}`);
  }
  return { executable, root };
}

async function resolveUvExecutable(): Promise<string> {
  const onPath = Bun.which("uv");
  if (onPath !== null) return onPath;
  const candidates =
    process.platform === "win32"
      ? [path.join(homedir(), ".local", "bin", "uv.exe")]
      : [path.join(homedir(), ".local", "bin", "uv"), "/root/.local/bin/uv"];
  for (const candidate of candidates) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  throw new Error(
    "uv executable is required to provision Media subtitle tools",
  );
}

async function runChecked(
  command: readonly string[],
  options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): Promise<void> {
  const child = Bun.spawn([...command], {
    cwd: options.cwd ?? mediaRoot,
    env: options.env ?? Bun.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `Command failed (${String(exitCode)}): ${command.join(" ")}\n${stdout}\n${stderr}`.trim(),
    );
  }
}

async function atomicSymlink(
  target: string,
  destination: string,
): Promise<void> {
  const temporary = `${destination}.tmp-${crypto.randomUUID()}`;
  await rm(temporary, { force: true });
  await symlink(target, temporary);
  await rename(temporary, destination);
}

async function atomicFile(
  content: string,
  destination: string,
  mode?: number,
): Promise<void> {
  const temporary = `${destination}.tmp-${crypto.randomUUID()}`;
  await Bun.write(temporary, content);
  if (mode !== undefined) {
    await chmod(temporary, mode);
  }
  await rename(temporary, destination);
}

const RegexSmokeResponseSchema = z.object({
  protocolVersion: z.literal(1),
  engine: z.literal("dotnet-ignorecase"),
  culture: z.literal("en-US"),
  observations: z.array(z.object({ result: z.string() })),
});

function windowsSystemEnv(): Record<string, string | undefined> {
  if (process.platform !== "win32") return {};
  return {
    ...(Bun.env["SystemRoot"] === undefined
      ? {}
      : { SystemRoot: Bun.env["SystemRoot"] }),
    ...(Bun.env["ComSpec"] === undefined
      ? {}
      : { ComSpec: Bun.env["ComSpec"] }),
  };
}

function verifyRegexOracle(executable: string): void {
  const request = JSON.stringify({
    protocolVersion: 1,
    requests: [
      { pattern: "(?<=Movie[ .])2160p", value: "Movie.2160P.WEB" },
      { pattern: "(?<!HD)TV", value: "HDTV" },
      { pattern: "(", value: "invalid" },
    ],
  });
  const result = Bun.spawnSync([executable], {
    stdin: new TextEncoder().encode(request),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: Bun.env["PATH"],
      ...windowsSystemEnv(),
      DOTNET_NOLOGO: "1",
      LANG: "en_US.UTF-8",
    },
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `RegexOracle smoke test failed (${String(result.exitCode)}): ${result.stderr.toString().trim()}`,
    );
  }
  const parsed = RegexSmokeResponseSchema.parse(
    JSON.parse(result.stdout.toString()),
  );
  const outcomes = parsed.observations.map((item) => item.result);
  if (
    outcomes.length !== 3 ||
    outcomes[0] !== "match" ||
    outcomes[1] !== "no_match" ||
    outcomes[2] !== "unknown"
  ) {
    throw new Error(
      `RegexOracle protocol mismatch: ${JSON.stringify(outcomes)}`,
    );
  }
}

async function ensureRegexOracle(cacheRoot: string): Promise<string> {
  const rid = dotnetRuntimeIdentifier();
  const dotnet = await resolvePinnedDotnet();
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(`rid:${rid}\ndotnet:${dotnet.root}\n`);
  for (const relativePath of regexOracleInputs) {
    hasher.update(`${relativePath}\n`);
    hasher.update(await Bun.file(path.join(mediaRoot, relativePath)).bytes());
    hasher.update("\n");
  }
  const digest = hasher.digest("hex").slice(0, 24);
  const entryDir = path.join(cacheRoot, `regex-oracle-${rid}-${digest}`);
  const publishedBinary = resolveRegexOracleBinary(
    path.join(entryDir, "publish"),
  );
  const readyMarker = path.join(entryDir, "ready");

  if (
    !(await Bun.file(readyMarker).exists()) ||
    !(await Bun.file(publishedBinary).exists())
  ) {
    await rm(entryDir, { recursive: true, force: true });
    const stagingDir = `${entryDir}.tmp-${crypto.randomUUID()}`;
    await mkdir(stagingDir, { recursive: true });
    try {
      await runChecked(
        [
          dotnet.executable,
          "publish",
          path.join(mediaRoot, "scripts", "regex-oracle", "RegexOracle.csproj"),
          "--configuration",
          "Release",
          "--runtime",
          rid,
          "--self-contained",
          "true",
          "--artifacts-path",
          path.join(stagingDir, "build"),
          "--output",
          path.join(stagingDir, "publish"),
        ],
        {
          env: {
            ...Bun.env,
            DOTNET_ROOT: dotnet.root,
            DOTNET_MULTILEVEL_LOOKUP: "0",
            DOTNET_CLI_TELEMETRY_OPTOUT: "1",
            DOTNET_NOLOGO: "1",
            DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
          },
        },
      );
      const stagedBinary = resolveRegexOracleBinary(
        path.join(stagingDir, "publish"),
      );
      verifyRegexOracle(stagedBinary);
      await Bun.write(path.join(stagingDir, "ready"), `${digest}\n`);
      await rename(stagingDir, entryDir);
    } catch (error) {
      await rm(stagingDir, { recursive: true, force: true });
      throw error;
    }
  }

  return publishedBinary;
}

function subtitleToolsEnv(): Record<string, string | undefined> {
  if (process.platform === "win32") {
    return {
      PATH: Bun.env["PATH"],
      ...windowsSystemEnv(),
    };
  }
  return {
    PATH: ["/usr/local/bin", "/usr/bin", "/bin", "/opt/homebrew/bin"].join(
      path.delimiter,
    ),
  };
}

function verifySubtitleTools(venvPython: string, ffsubsyncBin: string): void {
  const env = subtitleToolsEnv();
  const pythonCheck = Bun.spawnSync(
    [
      venvPython,
      "-c",
      'from importlib.metadata import version; import numpy, webrtcvad; assert version("ffsubsync") == "0.5.1"',
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      env,
      windowsHide: true,
    },
  );
  if (pythonCheck.exitCode !== 0) {
    throw new Error(
      `Subtitle Python environment verification failed: ${pythonCheck.stderr.toString().trim()}`,
    );
  }
  const ffsubsyncCheck = Bun.spawnSync([ffsubsyncBin, "--version"], {
    stdout: "pipe",
    stderr: "pipe",
    env,
    windowsHide: true,
  });
  if (ffsubsyncCheck.exitCode !== 0) {
    throw new Error(
      `ffsubsync verification failed: ${ffsubsyncCheck.stderr.toString().trim()}`,
    );
  }
}

async function ensureSubtitleVenv(cacheRoot: string): Promise<{
  readonly venvPython: string;
  readonly ffsubsyncBin: string;
}> {
  const uv = await resolveUvExecutable();
  const buildReq = path.join(mediaRoot, subtitleBuildRequirements);
  const runtimeReq = path.join(mediaRoot, subtitleRequirements);
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(
    `v2\nplatform:${process.platform}-${process.arch}\npython:3.13\n`,
  );
  hasher.update(await Bun.file(buildReq).bytes());
  hasher.update("\n");
  hasher.update(await Bun.file(runtimeReq).bytes());
  const digest = hasher.digest("hex").slice(0, 24);
  const entryDir = path.join(
    cacheRoot,
    `subtitles-${process.platform}-${process.arch}-${digest}`,
  );
  const venvDir = path.join(entryDir, "venv");
  const { venvPython, ffsubsyncBin } = resolveVenvPaths(venvDir);
  const readyMarker = path.join(entryDir, "ready");

  // Python console_scripts embed the absolute interpreter path at install time,
  // so build in place under the caller's advisory lock and seal with `ready`.
  if (
    !(await Bun.file(readyMarker).exists()) ||
    !(await Bun.file(venvPython).exists()) ||
    !(await Bun.file(ffsubsyncBin).exists())
  ) {
    await rm(entryDir, { recursive: true, force: true });
    await mkdir(entryDir, { recursive: true });
    try {
      await runChecked([uv, "venv", "--python", "3.13", venvDir]);
      await runChecked([
        uv,
        "pip",
        "install",
        "--python",
        venvPython,
        "--require-hashes",
        "--only-binary",
        ":all:",
        "-r",
        buildReq,
      ]);
      await runChecked([
        uv,
        "pip",
        "install",
        "--python",
        venvPython,
        "--require-hashes",
        "--no-build-isolation",
        "-r",
        runtimeReq,
      ]);
      verifySubtitleTools(venvPython, ffsubsyncBin);
      await Bun.write(readyMarker, `${digest}\n`);
    } catch (error) {
      await rm(entryDir, { recursive: true, force: true });
      throw error;
    }
  }

  return { venvPython, ffsubsyncBin };
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function cmdQuote(value: string): string {
  if (value.includes('"') || value.includes("\r") || value.includes("\n")) {
    throw new Error(`Unsafe character in Windows command path: ${value}`);
  }
  return `"${value}"`;
}

async function linkVerifiedNativeTools(
  regexBinary: string,
  subtitles: { readonly venvPython: string; readonly ffsubsyncBin: string },
): Promise<void> {
  const analysisScript = path.join(
    mediaRoot,
    "scripts",
    "subtitle-analysis.py",
  );
  if (!(await Bun.file(analysisScript).exists())) {
    throw new Error(`Missing subtitle analysis script at ${analysisScript}`);
  }
  verifyRegexOracle(regexBinary);
  verifySubtitleTools(subtitles.venvPython, subtitles.ffsubsyncBin);

  await mkdir(generatedBinDir, { recursive: true });
  const linked = resolveLinkedToolPaths(generatedBinDir);
  if (process.platform === "win32") {
    await Promise.all([
      atomicFile(
        `@echo off\r\n${cmdQuote(regexBinary)} %*\r\n`,
        linked.regexOracle,
      ),
      atomicFile(
        `@echo off\r\n${cmdQuote(subtitles.ffsubsyncBin)} %*\r\n`,
        linked.ffsubsync,
      ),
      atomicFile(
        `@echo off\r\n${cmdQuote(subtitles.venvPython)} ${cmdQuote(analysisScript)} %*\r\n`,
        linked.mediaSubtitleAnalysis,
      ),
    ]);
    return;
  }

  await atomicSymlink(regexBinary, linked.regexOracle);
  await atomicSymlink(subtitles.ffsubsyncBin, linked.ffsubsync);
  await atomicFile(
    `#!/bin/sh\nexec ${shellSingleQuote(subtitles.venvPython)} ${shellSingleQuote(analysisScript)} "$@"\n`,
    linked.mediaSubtitleAnalysis,
    0o755,
  );
}

export async function ensureMediaNativeTools(): Promise<void> {
  const imageRoot = Bun.env["MEDIA_NATIVE_TOOLS_IMAGE_ROOT"];
  if (imageRoot !== undefined) {
    await verifyImageNativeToolsInputs(repositoryRoot, imageRoot);
    await linkVerifiedNativeTools("/opt/media-regex/RegexOracle", {
      venvPython: "/opt/media-subtitles/venv/bin/python",
      ffsubsyncBin: "/opt/media-subtitles/venv/bin/ffsubsync",
    });
    return;
  }

  const cacheRoot = resolveCacheRoot();
  await mkdir(cacheRoot, { recursive: true });
  const releaseLock = await acquireAdvisoryLock(path.join(cacheRoot, ".lock"));
  try {
    const [regexBinary, subtitles] = await Promise.all([
      ensureRegexOracle(cacheRoot),
      ensureSubtitleVenv(cacheRoot),
    ]);
    await linkVerifiedNativeTools(regexBinary, subtitles);
  } finally {
    await releaseLock();
  }
}

if (import.meta.main) {
  await ensureMediaNativeTools();
}
