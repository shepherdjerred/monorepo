#!/usr/bin/env bun
/**
 * Render chezmoi templates in `packages/dotfiles` and `packages/dotfiles-windows`
 * across OS/profile combinations using stub data and fake `op` /
 * `with-service-account.sh` shims, then lint rendered shell and Python scripts.
 */

import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runAllowExit } from "../../lib/run.ts";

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

type RenderEnv = {
  readonly workDir: string;
  readonly repoRoot: string;
  readonly env: Record<string, string>;
  readonly unsetEnv: string[];
};

type Collected = {
  readonly files: { readonly shell: string[]; readonly python: string[] };
  readonly templates: {
    readonly shell: Set<string>;
    readonly python: Set<string>;
  };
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

async function prepareRenderEnv(repoRoot: string): Promise<RenderEnv> {
  const workDir = await mkdtemp(path.join(tmpdir(), "chezmoi-templates-"));
  const p = (...parts: string[]) => path.join(workDir, ...parts);
  try {
    const dirs = [
      p("bin"),
      p("stub-repo/packages"),
      p("stub-repo/scripts/onepassword"),
      p("rendered"),
    ];
    await Promise.all(dirs.map((d) => mkdir(d, { recursive: true })));
    const fakeOp = p("bin/op");
    const fakeWrapper = p(
      "stub-repo/scripts/onepassword/with-service-account.sh",
    );
    await Promise.all([
      writeFile(fakeOp, "#!/bin/sh\nprintf '%s\\n' 'stub-secret-value'\n"),
      writeFile(fakeWrapper, '#!/bin/sh\nexec "$@"\n'),
      writeFile(p("chezmoi.toml"), ""),
    ]);
    await Promise.all([chmod(fakeOp, 0o755), chmod(fakeWrapper, 0o755)]);

    for (const pkg of ["dotfiles", "dotfiles-windows"]) {
      const targetDir = path.join(repoRoot, "packages", pkg);
      if (
        await lstat(targetDir).then(
          () => true,
          () => false,
        )
      ) {
        await symlink(targetDir, p("stub-repo/packages", pkg));
      }
    }
    const shellcheckRc = path.join(repoRoot, ".shellcheckrc");
    if (await Bun.file(shellcheckRc).exists()) {
      await copyFile(shellcheckRc, p("rendered/.shellcheckrc"));
    }
    const opSessions = Object.keys(Bun.env).filter((key) =>
      key.startsWith("OP_SESSION_"),
    );
    return {
      workDir,
      repoRoot,
      env: { PATH: `${p("bin")}:${Bun.env["PATH"] ?? ""}` },
      unsetEnv: [
        "OP_SERVICE_ACCOUNT_TOKEN",
        "OP_CONNECT_TOKEN",
        "OP_CONNECT_HOST",
        ...opSessions,
      ],
    };
  } catch (error) {
    await rm(workDir, { recursive: true, force: true });
    throw error;
  }
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const state: { failed: boolean } = { failed: false };
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (!state.failed && index < items.length) {
        const current = items[index];
        index += 1;
        if (current !== undefined) {
          try {
            await worker(current);
          } catch (error) {
            state.failed = true;
            throw error;
          }
        }
      }
    },
  );
  const results = await Promise.allSettled(runners);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

async function saveVariant(
  ctx: RenderEnv,
  entry: {
    readonly tmpl: string;
    readonly target: Target;
    readonly stdout: string;
    readonly seen: {
      readonly shell: Set<string>;
      readonly python: Set<string>;
    };
    readonly collected: Collected;
  },
): Promise<void> {
  if (entry.stdout.trim() === "") return;
  const kind = classifyRenderedOutput(entry.stdout);
  if (kind === "other") return;
  entry.collected.templates[kind].add(entry.tmpl);
  if (entry.seen[kind].has(entry.stdout)) return;
  entry.seen[kind].add(entry.stdout);
  const outPath = path.join(
    ctx.workDir,
    "rendered",
    entry.target.os,
    entry.target.profile,
    `${entry.tmpl}${kind === "shell" ? ".sh" : ".py"}`,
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
  const seen = { shell: new Set<string>(), python: new Set<string>() };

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

/** Render and lint all chezmoi shell and Python templates. */
export async function checkChezmoiTemplates(
  options: {
    readonly repoRoot?: string;
    readonly templates?: readonly string[];
    readonly requireBothLanguages?: boolean;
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
      files: { shell: [], python: [] },
      templates: { shell: new Set<string>(), python: new Set<string>() },
      errors: [],
    };
    await runWithConcurrency(templates, RENDER_CONCURRENCY, async (tmpl) => {
      await renderTemplateVariants(tmpl, ctx, collected);
    });
    const { shell, python } = collected.files;
    shell.sort();
    python.sort();

    if (requireBoth && shell.length === 0)
      collected.errors.push(
        "check-chezmoi-templates: no rendered shell templates found",
      );
    if (requireBoth && python.length === 0)
      collected.errors.push(
        "check-chezmoi-templates: no rendered Python templates found",
      );
    if (shell.length > 0)
      await runLinter(
        "shellcheck",
        ["shellcheck", ...shell],
        repoRoot,
        collected.errors,
      );
    if (python.length > 0) {
      await runLinter(
        "ruff check",
        [
          "ruff",
          "check",
          "--config",
          path.join(repoRoot, "ruff.toml"),
          ...python,
        ],
        repoRoot,
        collected.errors,
      );
      await runLinter(
        "pyright",
        ["bunx", "--no-install", "pyright", ...python],
        repoRoot,
        collected.errors,
      );
    }
    return {
      renderedTemplates: templates.length,
      shellTemplates: collected.templates.shell.size,
      shellVariants: shell.length,
      pythonTemplates: collected.templates.python.size,
      pythonVariants: python.length,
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
        `${result.pythonTemplates.toString()} python templates / ${result.pythonVariants.toString()} variants)`,
    );
  }
}
