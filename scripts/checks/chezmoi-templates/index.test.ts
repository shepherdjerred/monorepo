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
import { describe, expect, test } from "vitest";
import {
  checkChezmoiTemplates,
  classifyRenderedOutput,
  isRenderableTemplate,
} from "./index.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");

async function createFixtureRepo(
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "chezmoi-templates-test-"));
  await mkdir(path.join(dir, "packages", "dotfiles"), { recursive: true });
  await copyFile(
    path.join(REPO_ROOT, ".shellcheckrc"),
    path.join(dir, ".shellcheckrc"),
  );
  await copyFile(
    path.join(REPO_ROOT, "ruff.toml"),
    path.join(dir, "ruff.toml"),
  );
  await copyFile(
    path.join(REPO_ROOT, "pyrightconfig.json"),
    path.join(dir, "pyrightconfig.json"),
  );
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, content);
  }
  return dir;
}

describe("isRenderableTemplate", () => {
  test("selects standalone dotfiles templates and excludes init/partials", () => {
    expect(
      isRenderableTemplate("packages/dotfiles/run_after_sync-theme.sh.tmpl"),
    ).toBe(true);
    expect(
      isRenderableTemplate(
        "packages/dotfiles-windows/dot_local/bin/executable_update.tmpl",
      ),
    ).toBe(true);
    expect(isRenderableTemplate("packages/dotfiles/.chezmoi.toml.tmpl")).toBe(
      false,
    );
    expect(
      isRenderableTemplate(
        "packages/dotfiles/.chezmoitemplates/modify-json.py.tmpl",
      ),
    ).toBe(false);
    expect(isRenderableTemplate("packages/dotfiles/install.sh")).toBe(false);
    expect(isRenderableTemplate("packages/other/foo.sh.tmpl")).toBe(false);
  });
});

describe("classifyRenderedOutput", () => {
  test("classifies shell, python, and other outputs by shebang", () => {
    expect(classifyRenderedOutput("#!/bin/sh\necho hi\n")).toBe("shell");
    expect(
      classifyRenderedOutput("#!/usr/bin/env bash\nset -euo pipefail\n"),
    ).toBe("shell");
    expect(classifyRenderedOutput("#!/usr/bin/env python3\nprint(1)\n")).toBe(
      "python",
    );
    expect(classifyRenderedOutput("[user]\nname = Test\n")).toBe("other");
  });
});

describe("checkChezmoiTemplates", () => {
  test("passes on clean shell and Python templates, including stubbed onepasswordRead", async () => {
    const fixture = await createFixtureRepo({
      "packages/dotfiles/run_after_ok.sh.tmpl": [
        "#!/bin/sh",
        "set -eu",
        '# token-sha: {{ onepasswordRead "op://vault/item/field" | sha256sum }}',
        String.raw`printf "%s\n" "{{ .profile }}"`,
        "",
      ].join("\n"),
      "packages/dotfiles/modify_ok.json.tmpl": [
        "#!/usr/bin/env python3",
        "from __future__ import annotations",
        "",
        "",
        "def greet(name: str) -> str:",
        '    return f"hello {name}"',
        "",
        "",
        'print(greet("{{ .profile }}"))',
        "",
      ].join("\n"),
    });

    try {
      const result = await checkChezmoiTemplates({
        repoRoot: fixture,
        templates: [
          "packages/dotfiles/run_after_ok.sh.tmpl",
          "packages/dotfiles/modify_ok.json.tmpl",
        ],
      });
      expect(result.errors).toEqual([]);
      expect(result.shellTemplates).toBe(1);
      expect(result.pythonTemplates).toBe(1);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  test("fails when a seeded shellcheck violation is inside a .tmpl file", async () => {
    const fixture = await createFixtureRepo({
      "packages/dotfiles/run_after_bad.sh.tmpl": [
        '{{- if eq .chezmoi.os "darwin" -}}',
        "#!/bin/sh",
        "set -eu",
        'greeting="$1-{{ .profile }}"',
        "echo $greeting",
        "{{- end -}}",
        "",
      ].join("\n"),
    });

    try {
      const result = await checkChezmoiTemplates({
        repoRoot: fixture,
        templates: ["packages/dotfiles/run_after_bad.sh.tmpl"],
        requireBothLanguages: false,
      });
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain("SC2086");
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  test("fails when a seeded ruff or pyright violation is inside a Python .tmpl file", async () => {
    const fixture = await createFixtureRepo({
      "packages/dotfiles/modify_bad.json.tmpl": [
        "#!/usr/bin/env python3",
        "import os",
        "",
        "def bad(x):",
        "    return x",
        "",
      ].join("\n"),
    });

    try {
      const result = await checkChezmoiTemplates({
        repoRoot: fixture,
        templates: ["packages/dotfiles/modify_bad.json.tmpl"],
        requireBothLanguages: false,
      });
      expect(result.errors.length).toBeGreaterThanOrEqual(2);
      expect(result.errors.some((error) => error.includes("F401"))).toBe(true);
      expect(
        result.errors.some((error) =>
          error.includes("reportMissingParameterType"),
        ),
      ).toBe(true);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  test("stubs scripts/onepassword/with-service-account.sh without real credentials", async () => {
    const fixture = await createFixtureRepo({
      "packages/dotfiles/private_dot_kube/config.tmpl": [
        "apiVersion: v1",
        'ca: {{ output (joinPath .chezmoi.sourceDir "../../scripts/onepassword/with-service-account.sh") "op" "read" "op://vault/item/ca" | trim }}',
        "",
      ].join("\n"),
    });

    try {
      const result = await checkChezmoiTemplates({
        repoRoot: fixture,
        templates: ["packages/dotfiles/private_dot_kube/config.tmpl"],
        requireBothLanguages: false,
      });
      expect(result.errors).toEqual([]);
      expect(result.renderedTemplates).toBe(1);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  test("classifies .ps1.tmpl as powershell and fails when Set-StrictMode is missing", async () => {
    expect(
      classifyRenderedOutput(
        "Set-StrictMode -Version Latest\n",
        "packages/dotfiles-windows/run_after_demo.ps1.tmpl",
      ),
    ).toBe("powershell");

    const fixture = await createFixtureRepo({
      "packages/dotfiles-windows/run_after_bad.ps1.tmpl": [
        "# Missing Set-StrictMode",
        "$ErrorActionPreference = 'Stop'",
        "Write-Output '{{ .profile }}'",
        "",
      ].join("\n"),
    });
    const fakePwsh = path.join(fixture, "fake-pwsh");
    await writeFile(
      fakePwsh,
      '#!/bin/sh\nprintf \'{"diagnostics":[],"suppressed":[],"unformatted":[]}\\n\'\n',
    );
    await chmod(fakePwsh, 0o755);

    try {
      const result = await checkChezmoiTemplates({
        repoRoot: fixture,
        templates: ["packages/dotfiles-windows/run_after_bad.ps1.tmpl"],
        requireBothLanguages: false,
        pwshBin: fakePwsh,
      });
      expect(result.powershellTemplates).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain("strict-mode failed");
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });
});
