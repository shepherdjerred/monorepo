#!/usr/bin/env bun
/**
 * Render chezmoi templates in `packages/dotfiles` and `packages/dotfiles-windows`
 * across their OS and profile combinations using stub template data and a fake
 * `op` executable (never reading real secrets), then lint rendered shell scripts
 * with `shellcheck` and rendered Python scripts with `ruff` and `pyright`.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runAllowExit } from "../../lib/run.ts";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import {
  prepareRenderEnv,
  type RenderEnv,
  type RenderTarget,
  runWithConcurrency,
  stubOverrideData,
  UNIX_TARGETS,
  WINDOWS_TARGETS,
} from "./render-env.ts";

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const UNIX_PREFIX = "packages/dotfiles/";
const WINDOWS_PREFIX = "packages/dotfiles-windows/";
const RENDER_CONCURRENCY = 8;
const SHELL_SHEBANG =
  /^#!\s*\/(?:usr\/)?bin\/(?:env\s+(?:-S\s+)?)?(?:ba|da|k)?sh\b/u;
const PYTHON_SHEBANG =
  /^#!\s*\/(?:usr\/)?bin\/(?:env\s+(?:-S\s+)?)?python3?(?:\.\d+)?\b/u;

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
  const outPath = path.join(
    entry.renderedDir,
    entry.target.os,
    entry.target.profile,
    `${entry.tmpl}${entry.ext}`,
  );
  await mkdir(path.dirname(outPath), { recursive: true });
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
  const stubSourceDir = path.join(ctx.stubRepoRoot, pkg);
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
        stubOverrideData(target, isWindows, stubSourceDir),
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

  const ctx = await prepareRenderEnv(repoRoot);

  try {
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
    await rm(ctx.workDir, { recursive: true, force: true });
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
