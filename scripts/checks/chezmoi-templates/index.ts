#!/usr/bin/env bun
/**
 * Render chezmoi templates in `packages/dotfiles` and `packages/dotfiles-windows`
 * across their OS and profile combinations using stub template data and a fake
 * `op` executable (never reading real secrets), then lint rendered shell scripts
 * with `shellcheck` and rendered Python scripts with `ruff` and `pyright`.
 */

import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runAllowExit } from "../../lib/run.ts";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const UNIX_PREFIX = "packages/dotfiles/";
const WINDOWS_PREFIX = "packages/dotfiles-windows/";
const RENDER_CONCURRENCY = 8;
const SHELL_SHEBANG =
  /^#!\s*\/(?:usr\/)?bin\/(?:env\s+(?:-S\s+)?)?(?:ba|da|k)?sh\b/u;
const PYTHON_SHEBANG =
  /^#!\s*\/(?:usr\/)?bin\/(?:env\s+(?:-S\s+)?)?python3?(?:\.\d+)?\b/u;

type RenderTarget = {
  readonly os: "darwin" | "linux" | "windows";
  readonly profile: "workstation" | "agent-host" | "assistant-host";
};

const UNIX_TARGETS: readonly RenderTarget[] = [
  { os: "darwin", profile: "workstation" },
  { os: "darwin", profile: "agent-host" },
  { os: "darwin", profile: "assistant-host" },
  { os: "linux", profile: "workstation" },
  { os: "linux", profile: "agent-host" },
];
const WINDOWS_TARGETS: readonly RenderTarget[] = [
  { os: "windows", profile: "workstation" },
];

type CheckOptions = {
  readonly repoRoot?: string;
  readonly templates?: readonly string[];
  readonly requireBothLanguages?: boolean;
};

type CheckResult = {
  readonly renderedTemplates: number;
  readonly shellTemplates: number;
  readonly shellVariants: number;
  readonly pythonTemplates: number;
  readonly pythonVariants: number;
  readonly errors: readonly string[];
};

type RenderEnv = {
  readonly repoRoot: string;
  readonly renderedDir: string;
  readonly emptyConfig: string;
  readonly stateFile: string;
  readonly cacheDir: string;
  readonly env: Record<string, string>;
  readonly unsetEnv: string[];
};

type Collected = {
  readonly shellFiles: string[];
  readonly pythonFiles: string[];
  readonly shellTemplates: Set<string>;
  readonly pythonTemplates: Set<string>;
  readonly errors: string[];
};

/** True for a standalone tracked dotfiles template (excludes init config and partials). */
export function isRenderableTemplate(filePath: string): boolean {
  return (
    filePath.endsWith(".tmpl") &&
    (filePath.startsWith(UNIX_PREFIX) || filePath.startsWith(WINDOWS_PREFIX)) &&
    !filePath.endsWith("/.chezmoi.toml.tmpl") &&
    !filePath.includes("/.chezmoitemplates/")
  );
}

/** Classify rendered template output by its shebang line. */
export function classifyRenderedOutput(
  content: string,
): "shell" | "python" | "other" {
  const firstLine = content.split("\n", 1)[0] ?? "";
  if (SHELL_SHEBANG.test(firstLine)) return "shell";
  if (PYTHON_SHEBANG.test(firstLine)) return "python";
  return "other";
}

function stubOverrideData(target: RenderTarget, isWindows: boolean): string {
  const homeDir = isWindows ? String.raw`C:\Users\stub` : "/Users/stub";
  return JSON.stringify({
    chezmoi: {
      os: target.os,
      arch: "arm64",
      homeDir,
      destDir: homeDir,
      hostname: "stub-host",
      username: "stub",
    },
    profile: target.profile,
    brokeredCredentials: false,
    codespaces: false,
  });
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (index < items.length) {
        const current = items[index];
        index += 1;
        if (current !== undefined) await worker(current);
      }
    },
  );
  await Promise.all(runners);
}

async function recordOutput(entry: {
  readonly tmpl: string;
  readonly target: RenderTarget;
  readonly stdout: string;
  readonly renderedDir: string;
  readonly seen: Set<string>;
  readonly templates: Set<string>;
  readonly files: string[];
  readonly ext: ".sh" | ".py";
}): Promise<void> {
  entry.templates.add(entry.tmpl);
  if (entry.seen.has(entry.stdout)) return;
  entry.seen.add(entry.stdout);
  const name = `${entry.tmpl.replaceAll("/", "__")}__${entry.target.os}__${entry.target.profile}${entry.ext}`;
  const outPath = path.join(entry.renderedDir, name);
  await writeFile(outPath, entry.stdout);
  entry.files.push(outPath);
}

async function renderTemplateVariants(
  tmpl: string,
  ctx: RenderEnv,
  collected: Collected,
): Promise<void> {
  const isWindows = tmpl.startsWith(WINDOWS_PREFIX);
  const pkg = isWindows ? "packages/dotfiles-windows" : "packages/dotfiles";
  const sourceDir = path.join(ctx.repoRoot, pkg);
  const absTmpl = path.join(ctx.repoRoot, tmpl);
  const seenShell = new Set<string>();
  const seenPython = new Set<string>();

  for (const target of isWindows ? WINDOWS_TARGETS : UNIX_TARGETS) {
    const result = await runAllowExit(
      [
        "chezmoi",
        "execute-template",
        "--source",
        sourceDir,
        "--config",
        ctx.emptyConfig,
        "--persistent-state",
        ctx.stateFile,
        "--cache",
        ctx.cacheDir,
        "--override-data",
        stubOverrideData(target, isWindows),
        "--no-tty",
        "-f",
        absTmpl,
      ],
      {
        cwd: ctx.repoRoot,
        env: ctx.env,
        unsetEnv: ctx.unsetEnv,
        capture: true,
        echoCapturedStdout: false,
      },
    );
    if (result.exitCode !== 0) {
      collected.errors.push(
        `render failed for ${tmpl} [${target.os}/${target.profile}]: ${result.stderr.trim()}`,
      );
      continue;
    }
    if (result.stdout.trim() === "") continue;
    const kind = classifyRenderedOutput(result.stdout);
    const shared = {
      tmpl,
      target,
      stdout: result.stdout,
      renderedDir: ctx.renderedDir,
    };
    if (kind === "shell") {
      await recordOutput({
        ...shared,
        seen: seenShell,
        templates: collected.shellTemplates,
        files: collected.shellFiles,
        ext: ".sh",
      });
    } else if (kind === "python") {
      await recordOutput({
        ...shared,
        seen: seenPython,
        templates: collected.pythonTemplates,
        files: collected.pythonFiles,
        ext: ".py",
      });
    }
  }
}

async function runLinter(
  label: string,
  command: string[],
  cwd: string,
  errors: string[],
): Promise<void> {
  const result = await runAllowExit(command, {
    cwd,
    capture: true,
    echoCapturedStdout: false,
  });
  if (result.exitCode !== 0) {
    const output = [result.stdout.trim(), result.stderr.trim()]
      .filter((part) => part !== "")
      .join("\n");
    errors.push(`${label} failed on rendered templates:\n${output}`);
  }
}

async function lintRenderedFiles(
  repoRoot: string,
  shellFiles: readonly string[],
  pythonFiles: readonly string[],
  errors: string[],
): Promise<void> {
  if (shellFiles.length > 0) {
    await runLinter(
      "shellcheck",
      ["shellcheck", ...shellFiles],
      repoRoot,
      errors,
    );
  }
  if (pythonFiles.length > 0) {
    await runLinter(
      "ruff check",
      [
        "ruff",
        "check",
        "--config",
        path.join(repoRoot, "ruff.toml"),
        ...pythonFiles,
      ],
      repoRoot,
      errors,
    );
    await runLinter(
      "pyright",
      ["bunx", "--no-install", "pyright", ...pythonFiles],
      repoRoot,
      errors,
    );
  }
}

/** Render and lint all chezmoi shell and Python templates. */
export async function checkChezmoiTemplates(
  options: CheckOptions = {},
): Promise<CheckResult> {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const requireBothLanguages = options.requireBothLanguages ?? true;
  const discovered =
    options.templates ??
    (await trackedExistingFiles([
      "packages/dotfiles",
      "packages/dotfiles-windows",
    ]));
  const templates =
    options.templates === undefined
      ? discovered
          .filter((filePath) => isRenderableTemplate(filePath))
          .toSorted()
      : [...discovered];

  if (templates.length === 0) {
    throw new Error("check-chezmoi-templates: no renderable .tmpl files found");
  }

  const workDir = await mkdtemp(path.join(tmpdir(), "chezmoi-templates-"));
  const binDir = path.join(workDir, "bin");
  const renderedDir = path.join(workDir, "rendered");
  const emptyConfig = path.join(workDir, "chezmoi.toml");
  const stateFile = path.join(workDir, "state.boltdb");
  const cacheDir = path.join(workDir, "cache");

  try {
    await mkdir(binDir, { recursive: true });
    await mkdir(renderedDir, { recursive: true });
    const fakeOp = path.join(binDir, "op");
    await writeFile(fakeOp, "#!/bin/sh\nprintf '%s\\n' 'stub-secret-value'\n");
    await chmod(fakeOp, 0o755);
    await writeFile(emptyConfig, "");

    const shellcheckRc = path.join(repoRoot, ".shellcheckrc");
    if (await Bun.file(shellcheckRc).exists()) {
      await copyFile(shellcheckRc, path.join(renderedDir, ".shellcheckrc"));
    }

    const opSessions = Object.keys(Bun.env).filter((key) =>
      key.startsWith("OP_SESSION_"),
    );
    const ctx: RenderEnv = {
      repoRoot,
      renderedDir,
      emptyConfig,
      stateFile,
      cacheDir,
      env: { PATH: `${binDir}:${Bun.env["PATH"] ?? ""}` },
      unsetEnv: [
        "OP_SERVICE_ACCOUNT_TOKEN",
        "OP_CONNECT_TOKEN",
        "OP_CONNECT_HOST",
        ...opSessions,
      ],
    };
    const collected: Collected = {
      shellFiles: [],
      pythonFiles: [],
      shellTemplates: new Set<string>(),
      pythonTemplates: new Set<string>(),
      errors: [],
    };

    await runWithConcurrency(templates, RENDER_CONCURRENCY, async (tmpl) => {
      await renderTemplateVariants(tmpl, ctx, collected);
    });
    collected.shellFiles.sort();
    collected.pythonFiles.sort();

    if (requireBothLanguages && collected.shellFiles.length === 0) {
      collected.errors.push(
        "check-chezmoi-templates: no rendered shell templates found",
      );
    }
    if (requireBothLanguages && collected.pythonFiles.length === 0) {
      collected.errors.push(
        "check-chezmoi-templates: no rendered Python templates found",
      );
    }

    await lintRenderedFiles(
      repoRoot,
      collected.shellFiles,
      collected.pythonFiles,
      collected.errors,
    );

    return {
      renderedTemplates: templates.length,
      shellTemplates: collected.shellTemplates.size,
      shellVariants: collected.shellFiles.length,
      pythonTemplates: collected.pythonTemplates.size,
      pythonVariants: collected.pythonFiles.length,
      errors: collected.errors,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const result = await checkChezmoiTemplates();
  if (result.errors.length > 0) {
    console.error(result.errors.join("\n\n"));
    return 1;
  }
  console.log(
    `check-chezmoi-templates: OK (${result.renderedTemplates.toString()} templates rendered; ` +
      `${result.shellTemplates.toString()} shell templates / ${result.shellVariants.toString()} variants, ` +
      `${result.pythonTemplates.toString()} python templates / ${result.pythonVariants.toString()} variants)`,
  );
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main();
}
