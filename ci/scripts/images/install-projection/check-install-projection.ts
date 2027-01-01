#!/usr/bin/env bun

/**
 * Check every Dockerfile install projection (install-projection.ts) against
 * Bun itself. The set is every packages/** Dockerfile whose manifests stage
 * runs workspace-manifests.ts, so non-application stages (the game images'
 * arcade contexts) are covered too.
 *
 *   frozen  `//#check-image-install-projection`, default tier. Projections
 *           (including the generated optional-peer anchor) are
 *           byte-deterministic, printLockfile reproduces bun.lock, and every
 *           install command each Dockerfile runs accepts its projection under
 *           `--frozen-lockfile --dry-run`: the projection is sufficient.
 *   drift   `//#test:extended`, extended tier (about seven minutes). Runs each
 *           install command for real (`--ignore-scripts`) from the full root
 *           files and from the projection, and fails on any difference in the
 *           installed packages or their links (install-drift.ts): the
 *           projection is exact.
 *
 * Usage: bun check-install-projection.ts frozen|drift [--report <file.json>]
 */

import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  isRecord,
  parseJsonc,
} from "../../../../packages/ops-model/src/images/image-selection-lockfile.ts";
import { loadWorkspaces } from "../../selectors/select-image-targets-workspaces.ts";
import {
  compareInstalls,
  type InstallSnapshot,
  type StoreEntry,
  storeEntryId,
} from "./install-drift.ts";
import {
  OPTIONAL_PEER_ANCHOR_DIR,
  printLockfile,
  projectInstallInputs,
} from "./install-projection.ts";
import {
  closureManifestPaths,
  readWorkspaceManifests,
  writeClosureManifests,
} from "../workspace-manifests.ts";

const repoRoot = path.resolve(import.meta.dir, "../../../..");

/** The whitespace-separated, single-quote-stripped words of a command line. */
function commandWords(line: string): string[] {
  return line
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => unquote(word));
}

function installedIds(installed: InstallSnapshot): number {
  return new Set([...installed.entries.values()].map((node) => node.id)).size;
}

type ImageInstall = {
  readonly dockerfile: string;
  readonly filters: readonly string[];
  /** Each `bun install` argument list the Dockerfile runs. */
  readonly installs: readonly (readonly string[])[];
};

const unquote = (word: string) => word.replace(/^'(.*)'$/, "$1");

/** Cache placement does not change Bun's dependency selection. Other prefixes
 * must be understood explicitly before this guard can model their installs. */
export function dockerfileInstalls(text: string): readonly string[][] {
  const commands = text
    .replaceAll("\\\n", " ")
    .split("\n")
    .filter((line) => /^RUN\s/u.test(line) && /\bbun\s+install\b/u.test(line));
  return commands.map((command) => {
    const match =
      /^RUN (?:XDG_CACHE_HOME=\/out\/renovate-cache )?bun install ([^\n]+)$/u.exec(
        command,
      );
    if (match?.[1] === undefined) {
      throw new Error(`unsupported projected install command: ${command}`);
    }
    return commandWords(match[1]);
  });
}

/** Every Dockerfile that installs from a projection, with its installs. */
export async function projectedImageInstalls(
  root: string,
): Promise<ImageInstall[]> {
  const dockerfiles = await Array.fromAsync(
    new Bun.Glob("packages/**/Dockerfile").scan({ cwd: root }),
  );
  const images: ImageInstall[] = [];
  for (const dockerfile of dockerfiles
    .filter((file) => !file.includes("/node_modules/"))
    .sort()) {
    const source = await Bun.file(path.join(root, dockerfile)).text();
    const text = source.replaceAll("\\\n", " ");
    const projection =
      /workspace-manifests\.ts \/workspace \/closure ([^\n]+)/.exec(text)?.[1];
    if (projection === undefined) continue;
    const installs = dockerfileInstalls(text);
    if (installs.length === 0) {
      throw new Error(`${dockerfile} projects a closure but never installs it`);
    }
    images.push({
      dockerfile,
      filters: commandWords(projection),
      installs,
    });
  }
  return images;
}

async function copyRelative(from: string, to: string, file: string) {
  await mkdir(path.dirname(path.join(to, file)), { recursive: true });
  await cp(path.join(from, file), path.join(to, file), { recursive: true });
}

/** Stage today's full root install inputs and the projection side by side. */
async function stage(image: ImageInstall, base: string) {
  const full = path.join(base, "full");
  const projected = path.join(base, "install");
  const manifests = closureManifestPaths(
    image.filters,
    await loadWorkspaces(repoRoot),
  );
  for (const file of [...manifests, "bun.lock", "bunfig.toml", "patches"]) {
    await copyRelative(repoRoot, full, file);
  }
  await writeClosureManifests(repoRoot, base, image.filters);
  await copyRelative(repoRoot, projected, "bunfig.toml");
  const dirs = manifests
    .filter((file) => file !== "package.json")
    .map((file) => path.dirname(file));
  return { full, projected, dirs };
}

function bunInstall(cwd: string, args: readonly string[]): string | null {
  const result = Bun.spawnSync(["bun", "install", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode === 0) return null;
  const output = `${result.stderr.toString()}${result.stdout.toString()}`;
  return output
    .split("\n")
    .filter((line) => /error|note/.test(line))
    .join(" | ");
}

async function symlinks(dir: string): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    // A workspace the filtered install did not link has no node_modules.
    return links;
  }
  for (const name of names) {
    if (name === ".bin" || name === ".bun") continue;
    const full = path.join(dir, name);
    if (name.startsWith("@")) {
      for (const [scoped, target] of await symlinks(full)) {
        links.set(`${name}/${scoped}`, target);
      }
    } else {
      const stat = await lstat(full);
      if (stat.isSymbolicLink()) links.set(name, await readlink(full));
    }
  }
  return links;
}

/** `../../zod@4.1.0/node_modules/zod` -> `zod@4.1.0`; other links -> workspace. */
function linkTarget(target: string): string {
  const entry = /(?:^|\/)([^/]+)\/node_modules\/(?:@[^/]+\/)?[^/]+$/.exec(
    target,
  );
  return entry?.[1] ?? `workspace:${target}`;
}

async function snapshot(
  root: string,
  dirs: readonly string[],
): Promise<InstallSnapshot> {
  const store = path.join(root, "node_modules/.bun");
  const entries = new Map<string, StoreEntry>();
  for (const entry of await readdir(store)) {
    if (entry === "node_modules") continue;
    const links = new Map<string, string>();
    for (const [name, target] of await symlinks(
      path.join(store, entry, "node_modules"),
    )) {
      links.set(name, linkTarget(target));
    }
    entries.set(entry, { id: storeEntryId(entry), links });
  }
  const roots = new Map<string, ReadonlyMap<string, string>>();
  for (const dir of dirs) {
    const links = new Map<string, string>();
    for (const [name, target] of await symlinks(
      path.join(root, dir, "node_modules"),
    )) {
      links.set(name, linkTarget(target));
    }
    if (links.size > 0) roots.set(dir, links);
  }
  return { entries, roots };
}

async function clearInstall(root: string, dirs: readonly string[]) {
  for (const dir of ["", ...dirs]) {
    await rm(path.join(root, dir, "node_modules"), {
      recursive: true,
      force: true,
    });
  }
}

async function checkFrozen(images: readonly ImageInstall[]): Promise<string[]> {
  const failures: string[] = [];
  const lockfile = await Bun.file(path.join(repoRoot, "bun.lock")).text();
  const parsed = parseJsonc(lockfile);
  if (!isRecord(parsed) || printLockfile(parsed) !== lockfile) {
    failures.push("printLockfile does not reproduce bun.lock byte for byte");
  }
  const rootManifest = await Bun.file(
    path.join(repoRoot, "package.json"),
  ).text();
  for (const image of images) {
    const base = await mkdtemp(path.join(tmpdir(), "install-projection-"));
    try {
      const { projected, dirs } = await stage(image, base);
      const again = projectInstallInputs({
        rootManifest,
        lockfile,
        workspaceManifests: await readWorkspaceManifests(repoRoot, dirs),
      });
      const written = await Bun.file(path.join(projected, "bun.lock")).text();
      const manifest = await Bun.file(
        path.join(projected, "package.json"),
      ).text();
      const anchorFile = Bun.file(
        path.join(projected, OPTIONAL_PEER_ANCHOR_DIR, "package.json"),
      );
      const anchor = (await anchorFile.exists())
        ? await anchorFile.text()
        : undefined;
      const installed = await readWorkspaceManifests(projected, dirs);
      if (
        dirs.some(
          (dir) => installed.get(dir) !== again.workspaceManifests.get(dir),
        ) ||
        again.lockfile !== written ||
        again.manifest !== manifest ||
        again.anchorManifest !== anchor
      ) {
        failures.push(`${image.dockerfile}: projection is not deterministic`);
      }
      for (const args of image.installs) {
        const error = bunInstall(projected, [...args, "--dry-run"]);
        const label = `${image.dockerfile} [${args.join(" ")}]`;
        console.log(`${error === null ? "ok  " : "FAIL"} ${label}`);
        if (error !== null) failures.push(`${label}: ${error}`);
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }
  return failures;
}

/** Allocated KiB of an install's node_modules trees. */
function installKiB(root: string, dirs: readonly string[]): number {
  const trees = ["", ...dirs].map((dir) =>
    path.join(root, dir, "node_modules"),
  );
  const result = Bun.spawnSync(["du", "-sk", ...trees], {
    stderr: "ignore",
    windowsHide: true,
  });
  return result.stdout
    .toString()
    .split("\n")
    .reduce((total, line) => total + (Number.parseInt(line, 10) || 0), 0);
}

type DriftRow = {
  image: string;
  /** `<Dockerfile dir> <bun install args>`. */
  install: string;
  today: number;
  projected: number;
  todayKiB: number;
  projectedKiB: number;
  removed: string;
  added: string;
  violations: readonly string[];
};

async function driftRow(
  image: ImageInstall,
  args: readonly string[],
  staged: { full: string; projected: string; dirs: readonly string[] },
): Promise<DriftRow> {
  const { full, projected, dirs } = staged;
  const install = [
    path.dirname(image.dockerfile),
    ...args.filter((arg) => arg !== "--frozen-lockfile"),
  ].join(" ");
  await clearInstall(full, dirs);
  await clearInstall(projected, dirs);
  const errors = [
    bunInstall(full, [...args, "--ignore-scripts"]),
    bunInstall(projected, [...args, "--ignore-scripts"]),
  ].filter((error) => error !== null);
  const empty = { today: 0, projected: 0, todayKiB: 0, projectedKiB: 0 };
  if (errors.length > 0) {
    return {
      image: image.dockerfile,
      install,
      ...empty,
      removed: "",
      added: "",
      violations: errors,
    };
  }
  const today = await snapshot(full, dirs);
  const after = await snapshot(projected, dirs);
  const report = compareInstalls(today, after);
  return {
    image: path.dirname(image.dockerfile),
    install,
    today: installedIds(today),
    projected: installedIds(after),
    todayKiB: installKiB(full, dirs),
    projectedKiB: installKiB(projected, dirs),
    removed: report.removed.join(" "),
    added: report.added.join(" "),
    violations: report.violations,
  };
}

async function checkDrift(
  images: readonly ImageInstall[],
): Promise<DriftRow[]> {
  const rows: DriftRow[] = [];
  for (const image of images) {
    const base = await mkdtemp(path.join(tmpdir(), "install-drift-"));
    try {
      const staged = await stage(image, base);
      for (const args of image.installs) {
        const row = await driftRow(image, args, staged);
        rows.push(row);
        console.log(
          `${row.violations.length === 0 ? "ok  " : "FAIL"} ${row.install}: full ${String(row.today)}, projected ${String(row.projected)}, removed ${row.removed || "-"}, added ${row.added || "-"}`,
        );
        for (const violation of row.violations) {
          console.log(`     ${violation}`);
        }
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }
  return rows;
}

if (import.meta.main) {
  const [mode, flag, reportPath] = Bun.argv.slice(2);
  const images = await projectedImageInstalls(repoRoot);
  if (mode === "frozen") {
    const failures = await checkFrozen(images);
    for (const failure of failures) console.error(`FAIL ${failure}`);
    console.log(
      `install projection: ${String(images.length)} Dockerfiles, ${String(failures.length)} failures`,
    );
    process.exitCode = failures.length === 0 ? 0 : 1;
  } else if (mode === "drift") {
    const rows = await checkDrift(images);
    if (flag === "--report" && reportPath !== undefined) {
      await Bun.write(reportPath, `${JSON.stringify(rows, null, 2)}\n`);
    }
    const failing = rows.filter((row) => row.violations.length > 0).length;
    console.log(
      `install drift: ${String(rows.length)} installs, ${String(failing)} failing`,
    );
    process.exitCode = failing === 0 ? 0 : 1;
  } else {
    throw new Error(
      "usage: check-install-projection.ts frozen|drift [--report <file.json>]",
    );
  }
}
