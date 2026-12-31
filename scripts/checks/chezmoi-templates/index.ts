#!/usr/bin/env bun
/**
 * Render chezmoi templates in `packages/dotfiles` and `packages/dotfiles-windows`
 * across OS/profile combinations using stub data and fake `op` /
 * `with-service-account.sh` shims, then lint rendered shell and Python scripts.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runAllowExit } from "../../lib/run.ts";
import { runPowerShellAnalyzer } from "../../tools/psscriptanalyzer.ts";
import { strictModeProblem } from "../powershell/check-powershell-strict-mode.ts";
import {
  prepareRenderEnv,
  type RenderEnv,
  runWithConcurrency,
} from "./render-env.ts";

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const UNIX_PREFIX = "packages/dotfiles/";
const WINDOWS_PREFIX = "packages/dotfiles-windows/";
const RENDER_CONCURRENCY = 8;
const SHELL_SHEBANG =
  /^#!\s*\/(?:usr\/)?bin\/(?:env\s+(?:-S\s+)?)?(?:ba|da|k)?sh\b/u;
const PYTHON_SHEBANG =
  /^#!\s*\/(?:usr\/)?bin\/(?:env\s+(?:-S\s+)?)?python3?(?:\.\d+)?\b/u;

type Target = {
  readonly os: "darwin" | "linux" | "windows";
  readonly profile: "workstation" | "agent-host" | "assistant-host";
};
const UNIX_TARGETS: readonly Target[] = [
  { os: "darwin", profile: "workstation" },
  { os: "darwin", profile: "agent-host" },
  { os: "darwin", profile: "assistant-host" },
  { os: "linux", profile: "workstation" },
  { os: "linux", profile: "agent-host" },
];
const WINDOWS_TARGETS: readonly Target[] = [
  { os: "windows", profile: "workstation" },
];

type TemplateLang = "shell" | "python" | "powershell";
type Collected = {
  readonly files: Record<TemplateLang, string[]>;
  readonly templates: Record<TemplateLang, Set<string>>;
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

/** Classify rendered template output by template name or shebang line. */
export function classifyRenderedOutput(
  content: string,
  templatePath?: string,
): "shell" | "python" | "powershell" | "other" {
  if (
    templatePath !== undefined &&
    /\.(?:ps1|psm1|psd1)\.tmpl$/u.test(templatePath)
  ) {
    return "powershell";
  }
  const firstLine = content.split("\n", 1)[0] ?? "";
  if (SHELL_SHEBANG.test(firstLine)) return "shell";
  if (PYTHON_SHEBANG.test(firstLine)) return "python";
  return "other";
}

async function discoverTemplates(repoRoot: string): Promise<string[]> {
  const res = await runAllowExit(
    ["git", "ls-files", "-z", "packages/dotfiles", "packages/dotfiles-windows"],
    { cwd: repoRoot, capture: true, echoCapturedStdout: false },
  );
  if (res.exitCode !== 0) {
    throw new Error(`git ls-files failed: ${res.stderr.trim()}`);
  }
  const candidates = res.stdout
    .split("\0")
    .filter((p) => isRenderableTemplate(p));
  const existing = await Promise.all(
    candidates.map(async (p) =>
      (await Bun.file(path.join(repoRoot, p)).exists()) ? p : null,
    ),
  );
  return existing.flatMap((p) => (p === null ? [] : [p])).toSorted();
}

function stubData(target: Target, isWindows: boolean, sourceDir: string) {
  const homeDir = isWindows ? String.raw`C:\Users\stub` : "/Users/stub";
  return JSON.stringify({
    chezmoi: {
      os: target.os,
      arch: "arm64",
      homeDir,
      destDir: homeDir,
      sourceDir,
      hostname: "stub-host",
      username: "stub",
    },
    profile: target.profile,
    brokeredCredentials: false,
    codespaces: false,
  });
}

function variantExtension(kind: TemplateLang, tmpl: string): string {
  if (kind === "shell") return ".sh";
  if (kind === "python") return ".py";
  if (tmpl.endsWith(".psm1.tmpl")) return ".psm1";
  return tmpl.endsWith(".psd1.tmpl") ? ".psd1" : ".ps1";
}

async function saveVariant(
  ctx: RenderEnv,
  entry: {
    readonly tmpl: string;
    readonly target: Target;
    readonly stdout: string;
    readonly seen: Record<TemplateLang, Set<string>>;
    readonly collected: Collected;
  },
): Promise<void> {
  if (entry.stdout.trim() === "") return;
  const kind = classifyRenderedOutput(entry.stdout, entry.tmpl);
  if (kind === "other") return;
  entry.collected.templates[kind].add(entry.tmpl);
  if (entry.seen[kind].has(entry.stdout)) return;
  entry.seen[kind].add(entry.stdout);
  if (kind === "powershell" && !entry.tmpl.endsWith(".psd1.tmpl")) {
    const problem = strictModeProblem(entry.stdout);
    if (problem !== undefined) {
      entry.collected.errors.push(
        `strict-mode failed for ${entry.tmpl} [${entry.target.os}/${entry.target.profile}]: ${problem}`,
      );
    }
  }
  const outPath = path.join(
    ctx.workDir,
    "rendered",
    entry.target.os,
    entry.target.profile,
    `${entry.tmpl}${variantExtension(kind, entry.tmpl)}`,
  );
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, entry.stdout);
  entry.collected.files[kind].push(outPath);
}

async function renderTemplateVariants(
  tmpl: string,
  ctx: RenderEnv,
  collected: Collected,
): Promise<void> {
  const isWindows = tmpl.startsWith(WINDOWS_PREFIX);
  const pkg = isWindows ? "packages/dotfiles-windows" : "packages/dotfiles";
  const sourceDir = path.join(ctx.repoRoot, pkg);
  const stubSourceDir = path.join(ctx.workDir, "stub-repo", pkg);
  const absTmpl = path.join(ctx.repoRoot, tmpl);
  const seen = {
    shell: new Set<string>(),
    python: new Set<string>(),
    powershell: new Set<string>(),
  };

  for (const target of isWindows ? WINDOWS_TARGETS : UNIX_TARGETS) {
    const cmd = [
      "chezmoi",
      "execute-template",
      "--source",
      sourceDir,
      "--config",
      path.join(ctx.workDir, "chezmoi.toml"),
      "--persistent-state",
      path.join(ctx.workDir, "state.boltdb"),
      "--cache",
      path.join(ctx.workDir, "cache"),
      "--override-data",
      stubData(target, isWindows, stubSourceDir),
      "--no-tty",
      "-f",
      absTmpl,
    ];
    const res = await runAllowExit(cmd, {
      cwd: ctx.repoRoot,
      env: ctx.env,
      unsetEnv: ctx.unsetEnv,
      capture: true,
      echoCapturedStdout: false,
    });
    if (res.exitCode !== 0) {
      collected.errors.push(
        `render failed for ${tmpl} [${target.os}/${target.profile}]: ${res.stderr.trim()}`,
      );
      continue;
    }
    await saveVariant(ctx, {
      tmpl,
      target,
      stdout: res.stdout,
      seen,
      collected,
    });
  }
}

async function runLinter(
  label: string,
  command: string[],
  cwd: string,
  errors: string[],
): Promise<void> {
  const res = await runAllowExit(command, {
    cwd,
    capture: true,
    echoCapturedStdout: false,
  });
  if (res.exitCode !== 0) {
    const out = [res.stdout.trim(), res.stderr.trim()]
      .filter((part) => part !== "")
      .join("\n");
    errors.push(`${label} failed on rendered templates:\n${out}`);
  }
}

async function lintRenderedTemplates(
  collected: Collected,
  ctx: RenderEnv,
  options: {
    readonly requireBoth: boolean;
    readonly requirePowerShell: boolean;
    readonly pwshBin?: string;
  },
): Promise<void> {
  const { shell, python, powershell } = collected.files;
  shell.sort();
  python.sort();
  powershell.sort();
  if (options.requireBoth && shell.length === 0)
    collected.errors.push(
      "check-chezmoi-templates: no rendered shell templates found",
    );
  if (options.requireBoth && python.length === 0)
    collected.errors.push(
      "check-chezmoi-templates: no rendered Python templates found",
    );
  if (options.requirePowerShell && powershell.length === 0)
    collected.errors.push(
      "check-chezmoi-templates: no rendered PowerShell templates found",
    );
  if (shell.length > 0)
    await runLinter(
      "shellcheck",
      ["shellcheck", ...shell],
      ctx.repoRoot,
      collected.errors,
    );
  if (python.length > 0) {
    await runLinter(
      "ruff check",
      [
        "ruff",
        "check",
        "--config",
        path.join(ctx.repoRoot, "ruff.toml"),
        ...python,
      ],
      ctx.repoRoot,
      collected.errors,
    );
    await runLinter(
      "pyright",
      ["bunx", "--no-install", "pyright", ...python],
      ctx.repoRoot,
      collected.errors,
    );
  }
  if (powershell.length > 0) {
    const renderedRoot = path.join(ctx.workDir, "rendered");
    const psFailures = await runPowerShellAnalyzer(powershell, {
      checkFormat: false,
      cwd: ctx.repoRoot,
      ...(options.pwshBin === undefined ? {} : { pwshBin: options.pwshBin }),
      displayPath: (file) => path.relative(renderedRoot, file),
    });
    if (psFailures.length > 0)
      collected.errors.push(
        `psscriptanalyzer failed on rendered templates:\n${psFailures.join("\n")}`,
      );
  }
}

/** Render and lint all chezmoi shell, Python, and PowerShell templates. */
export async function checkChezmoiTemplates(
  options: {
    readonly repoRoot?: string;
    readonly templates?: readonly string[];
    readonly requireBothLanguages?: boolean;
    readonly pwshBin?: string;
  } = {},
) {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const requireBoth = options.requireBothLanguages ?? true;
  const templates =
    options.templates === undefined
      ? await discoverTemplates(repoRoot)
      : [...options.templates];
  if (templates.length === 0) {
    throw new Error("check-chezmoi-templates: no renderable .tmpl files found");
  }

  const ctx = await prepareRenderEnv(repoRoot);
  try {
    const collected: Collected = {
      files: { shell: [], python: [], powershell: [] },
      templates: { shell: new Set(), python: new Set(), powershell: new Set() },
      errors: [],
    };
    await runWithConcurrency(templates, RENDER_CONCURRENCY, async (tmpl) => {
      await renderTemplateVariants(tmpl, ctx, collected);
    });
    await lintRenderedTemplates(collected, ctx, {
      requireBoth,
      requirePowerShell: requireBoth && options.templates === undefined,
      ...(options.pwshBin === undefined ? {} : { pwshBin: options.pwshBin }),
    });
    return {
      renderedTemplates: templates.length,
      shellTemplates: collected.templates.shell.size,
      shellVariants: collected.files.shell.length,
      pythonTemplates: collected.templates.python.size,
      pythonVariants: collected.files.python.length,
      powershellTemplates: collected.templates.powershell.size,
      powershellVariants: collected.files.powershell.length,
      errors: collected.errors,
    };
  } finally {
    await rm(ctx.workDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const result = await checkChezmoiTemplates();
  if (result.errors.length > 0) {
    console.error(result.errors.join("\n\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `check-chezmoi-templates: OK (${result.renderedTemplates.toString()} templates rendered; ` +
        `${result.shellTemplates.toString()} shell templates / ${result.shellVariants.toString()} variants, ` +
        `${result.pythonTemplates.toString()} python templates / ${result.pythonVariants.toString()} variants, ` +
        `${result.powershellTemplates.toString()} powershell templates / ${result.powershellVariants.toString()} variants)`,
    );
  }
}
