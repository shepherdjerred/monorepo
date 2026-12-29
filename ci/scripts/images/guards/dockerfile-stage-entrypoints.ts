import { readdir } from "node:fs/promises";
import nodePath from "node:path";
import {
  resolveFileCandidate,
  type WorkspaceGraph,
} from "./workspace-import-graph.ts";

export type DockerfileStage = {
  readonly name: string;
  readonly base: string;
  readonly lines: readonly string[];
};

const WORKSPACE_MANIFESTS_MARKER = "workspace-manifests.ts /workspace /closure";
const IGNORED_COPY_SOURCES = new Set(["prod-deps", "manifests"]);
const NON_SOURCE_PARENT_STAGES = new Set([
  "base",
  "deps",
  "web-deps",
  "prod-deps",
  "manifests",
]);
const BUN_BUILD_VALUE_FLAGS = new Set([
  "--target",
  "--outdir",
  "--outfile",
  "--external",
]);
const SKIPPED_SCAN_DIRS = new Set([
  "node_modules",
  "dist",
  "generated",
  "test",
  "tests",
  "testing",
  "e2e",
  "__tests__",
]);

/** Parse Dockerfile stages while collapsing backslash line continuations. */
export function parseDockerfileStages(
  dockerfileText: string,
): DockerfileStage[] {
  const stages: { name: string; base: string; lines: string[] }[] = [];
  for (const rawLine of dockerfileText
    .replaceAll(/\\\r?\n/g, " ")
    .split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const fromMatch = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(
      line,
    );
    if (fromMatch === null) {
      stages.at(-1)?.lines.push(line);
    } else {
      stages.push({
        base: fromMatch[1] ?? "",
        name: fromMatch[2] ?? String(stages.length),
        lines: [],
      });
    }
  }
  return stages;
}

/** Parse shell-quoted or bare arguments following `workspace-manifests.ts /workspace /closure`. */
export function parseWorkspaceManifestFilters(
  stages: readonly DockerfileStage[],
): string[] | undefined {
  for (const stage of stages) {
    for (const line of stage.lines) {
      if (!/^RUN\s/i.test(line)) continue;
      const markerIndex = line.indexOf(WORKSPACE_MANIFESTS_MARKER);
      if (markerIndex === -1) continue;
      const tail = line.slice(markerIndex + WORKSPACE_MANIFESTS_MARKER.length);
      return [...tail.matchAll(/'([^']+)'|"([^"]+)"|(\S+)/g)].map(
        (match) => match[1] ?? match[2] ?? match[3] ?? "",
      );
    }
  }
  return undefined;
}

/** Parse `--filter <pattern>` values from `RUN bun install ...` instructions in a stage. */
export function parseStageInstallFilters(stage: DockerfileStage): string[] {
  const filters: string[] = [];
  for (const line of stage.lines) {
    if (!/^RUN\s+bun\s+install\b/i.test(line)) continue;
    for (const match of line.matchAll(
      /--filter\s+(?:'([^']+)'|"([^"]+)"|(\S+))/g,
    )) {
      const value = match[1] ?? match[2] ?? match[3];
      if (value !== undefined) filters.push(value);
    }
  }
  return filters;
}

const PRISMA_GENERATE =
  /^(?:\w+=\S+\s+)*(?:bunx\s+(?:--\S+\s+)*)?prisma\s+generate\b/u;

/** One RUN can visit several workspaces to generate their clients. */
export function prismaWorkspaces(line: string, workdir: string): string[] {
  let cwd = workdir;
  const dirs: string[] = [];
  for (const command of line.slice(4).split(/\s*&&\s*/u)) {
    const cd = /^cd\s+(\S+)$/u.exec(command)?.[1];
    if (cd !== undefined) cwd = nodePath.posix.resolve(cwd, cd);
    if (PRISMA_GENERATE.test(command))
      dirs.push(nodePath.posix.relative("/app", cwd));
  }
  return dirs;
}

function normalizeCopyPath(rawPath: string): string {
  return rawPath
    .replace(/^\/app\//, "")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");
}

function collectCopyLinePaths(line: string, paths: Set<string>): void {
  if (!/^(?:COPY|ADD)\s/i.test(line)) return;
  const tokens = line.split(/\s+/).slice(1);
  let fromStage: string | undefined;
  let hasParents = false;
  const positional: string[] = [];
  for (const token of tokens) {
    if (token.startsWith("--from=")) {
      fromStage = token.slice("--from=".length);
    } else if (token === "--parents") {
      hasParents = true;
    } else if (!token.startsWith("--")) {
      positional.push(token);
    }
  }
  if (
    positional.length < 2 ||
    (fromStage !== undefined && IGNORED_COPY_SOURCES.has(fromStage))
  ) {
    return;
  }
  for (const source of positional.slice(0, -1)) {
    paths.add(normalizeCopyPath(source));
  }
  const destination = positional.at(-1);
  if (
    !hasParents &&
    destination !== undefined &&
    !["", ".", "./", "/app", "/app/"].includes(destination)
  ) {
    paths.add(normalizeCopyPath(destination));
  }
}

export function stageCopiedPaths(
  stage: DockerfileStage,
  stagesByName: ReadonlyMap<string, DockerfileStage>,
  includeBaseStages = false,
): string[] {
  const paths = new Set<string>();
  const visited = new Set<string>();
  let current = stage;
  while (!visited.has(current.name)) {
    visited.add(current.name);
    for (const line of current.lines) {
      collectCopyLinePaths(line, paths);
    }
    const parent = stagesByName.get(current.base);
    if (
      parent === undefined ||
      (!includeBaseStages && NON_SOURCE_PARENT_STAGES.has(parent.name))
    ) {
      break;
    }
    current = parent;
  }
  return [...paths];
}

async function readDirEntries(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isScannableSubdir(name: string): boolean {
  return !SKIPPED_SCAN_DIRS.has(name) && !name.startsWith(".");
}

function isTypeScriptSource(name: string): boolean {
  return (
    /\.(?:ts|tsx|mts)$/.test(name) &&
    !name.includes(".test.") &&
    !name.includes(".spec.")
  );
}

async function listMatchingFiles(
  rootDir: string,
  predicate: (name: string) => boolean,
): Promise<string[]> {
  const found: string[] = [];
  const pending = [rootDir];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (dir === undefined) continue;
    for (const entry of await readDirEntries(dir)) {
      if (entry.isDirectory() && isScannableSubdir(entry.name)) {
        pending.push(nodePath.join(dir, entry.name));
      } else if (entry.isFile() && predicate(entry.name)) {
        found.push(nodePath.join(dir, entry.name));
      }
    }
  }
  return found;
}

async function viteBuildEntries(
  pkgDir: string,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const entries: string[] = [];
  const pkgRoot = nodePath.join(graph.repoRoot, pkgDir);
  const viteConfig = nodePath.join(pkgRoot, "vite.config.ts");
  if (await Bun.file(viteConfig).exists()) entries.push(viteConfig);
  const rootHtml = nodePath.join(pkgRoot, "index.html");
  const htmlFiles = (await Bun.file(rootHtml).exists())
    ? [rootHtml]
    : await listMatchingFiles(pkgRoot, (name) => name.endsWith(".html"));
  for (const htmlAbs of htmlFiles) {
    const htmlDir = nodePath.dirname(htmlAbs);
    const htmlText = await Bun.file(htmlAbs).text();
    for (const match of htmlText.matchAll(
      /<script[^>]+src=["']([^"']+)["']/g,
    )) {
      const src = (match[1] ?? "").replace(/^\//, "");
      const candidate =
        (await resolveFileCandidate(
          nodePath.join(pkgRoot, src),
          graph.fileResolveCache,
        )) ??
        (await resolveFileCandidate(
          nodePath.join(htmlDir, src),
          graph.fileResolveCache,
        )) ??
        (await resolveFileCandidate(
          nodePath.join(nodePath.dirname(htmlDir), src),
          graph.fileResolveCache,
        ));
      if (candidate !== undefined) entries.push(candidate);
    }
  }
  return entries;
}

async function tscBuildEntries(
  pkgDir: string,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const srcDir = nodePath.join(graph.repoRoot, pkgDir, "src");
  const srcFiles = await listMatchingFiles(srcDir, isTypeScriptSource);
  return srcFiles.length > 0
    ? srcFiles
    : listMatchingFiles(
        nodePath.join(graph.repoRoot, pkgDir),
        isTypeScriptSource,
      );
}

async function bunBuildCommandEntries(
  command: string,
  cwdRel: string,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const entries: string[] = [];
  const tail = command.split(/\bbun\s+build\b/)[1] ?? "";
  const tokens = tail.trim().split(/\s+/);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (token === "") continue;
    if (token.startsWith("-")) {
      if (!token.includes("=") && BUN_BUILD_VALUE_FLAGS.has(token)) {
        index += 1;
      }
      continue;
    }
    const candidateBase = token.startsWith("/app/")
      ? nodePath.join(graph.repoRoot, token.slice("/app/".length))
      : nodePath.join(graph.repoRoot, cwdRel, token);
    const resolved = await resolveFileCandidate(
      candidateBase,
      graph.fileResolveCache,
    );
    if (resolved !== undefined) entries.push(resolved);
  }
  return entries;
}

async function commandBuildEntries(
  command: string,
  cwdRel: string,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const runMatch = /^bun(?:\s+--no-install)?\s+run\s+(\S+)/.exec(command);
  if (runMatch !== null) {
    const scriptName = runMatch[1] ?? "";
    if (scriptName === "generate") return [];
    const scriptBody = graph.byDir.get(cwdRel)?.scripts[scriptName];
    if (scriptBody === undefined) return [];
    const nested = await Promise.all(
      scriptBody
        .split(/\s*&&\s*/)
        .map((part) => commandBuildEntries(part.trim(), cwdRel, graph)),
    );
    return nested.flat();
  }
  if (/\bvite\s+build\b/.test(command)) return viteBuildEntries(cwdRel, graph);
  if (/\bbun\s+build\b/.test(command)) {
    return bunBuildCommandEntries(command, cwdRel, graph);
  }
  if (/\btsc\b/.test(command) && !command.includes("--noEmit")) {
    return tscBuildEntries(cwdRel, graph);
  }
  const directScript = /^bun\s+(?:\/app\/)?(packages\/\S+\.tsx?)/.exec(command);
  if (directScript?.[1] === undefined) return [];
  const resolved = await resolveFileCandidate(
    nodePath.join(graph.repoRoot, directScript[1]),
    graph.fileResolveCache,
  );
  return resolved === undefined ? [] : [resolved];
}

export async function stageBuildEntries(
  stage: DockerfileStage,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const entries = new Set<string>();
  for (const line of stage.lines) {
    if (!/^RUN\s/i.test(line)) continue;
    let cwdRel = "";
    for (const part of line.slice(4).split(/\s*&&\s*/)) {
      const trimmed = part.trim();
      const cdMatch = /^cd\s+(\S+)$/.exec(trimmed);
      if (cdMatch?.[1] !== undefined) {
        const dest = cdMatch[1];
        cwdRel = dest.startsWith("/app/")
          ? dest.slice("/app/".length)
          : nodePath.normalize(nodePath.join(cwdRel, dest));
        continue;
      }
      for (const entry of await commandBuildEntries(trimmed, cwdRel, graph)) {
        entries.add(entry);
      }
    }
  }
  return [...entries];
}

export async function resolveRuntimeEntrypoint(
  stage: DockerfileStage,
  graph: WorkspaceGraph,
): Promise<string | undefined> {
  const workdirLine = [...stage.lines]
    .reverse()
    .find((line) => /^WORKDIR\s+/i.test(line));
  const workdir = (
    workdirLine?.replace(/^WORKDIR\s+/i, "").trim() ?? "/app"
  ).replace(/^\/app\/?/, "");
  const cmdLine = stage.lines.find((line) => /^CMD\s+/i.test(line));
  const jsonMatch =
    cmdLine === undefined ? null : /^CMD\s+(\[.*\])$/i.exec(cmdLine);
  if (jsonMatch?.[1] === undefined) return undefined;
  const parsed: unknown = JSON.parse(jsonMatch[1]);
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
    return undefined;
  }
  let entryRel: string | undefined;
  if (
    parsed[0] === "bun" &&
    parsed[1] !== undefined &&
    !parsed[1].startsWith("dist/")
  ) {
    entryRel = nodePath.join(workdir, parsed[1]);
  } else if (parsed[0] === "/bin/sh" && parsed[2] !== undefined) {
    const shellBun = /\bbun\s+(?:run\s+)?(\S+\.tsx?)\b/.exec(parsed[2]);
    if (shellBun?.[1] !== undefined) {
      entryRel = nodePath.join(workdir, shellBun[1]);
    }
  }
  return entryRel === undefined
    ? undefined
    : resolveFileCandidate(
        nodePath.join(graph.repoRoot, entryRel),
        graph.fileResolveCache,
      );
}
