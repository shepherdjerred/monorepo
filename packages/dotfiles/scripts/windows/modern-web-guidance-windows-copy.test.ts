// Personal agent skills live once in packages/dotfiles/dot_agents/skills and
// are synced onto Windows as real files by run_onchange_before_sync-agent-skills.ps1.tmpl
// before Claude and Gemini adapter symlinks are created pointing at ~/.agents/skills.
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const dotfilesRoot = path.join(import.meta.dirname, "../..");
const macSkills = path.join(dotfilesRoot, "dot_agents/skills");
const windowsRoot = path.join(dotfilesRoot, "../dotfiles-windows");
const windowsSkillsDir = path.join(windowsRoot, "dot_agents/skills");
const skillsSyncTemplate = path.join(
  windowsRoot,
  "run_onchange_before_sync-agent-skills.ps1.tmpl",
);
const wingetShimTemplate = path.join(
  windowsRoot,
  "run_after_sync-winget-shims.ps1.tmpl",
);

async function existsDir(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

test("packages/dotfiles-windows has no duplicated git copies of personal skills", () => {
  const duplicated = [
    ...new Bun.Glob("**/*").scanSync({
      cwd: windowsRoot,
      dot: true,
    }),
  ]
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.startsWith("dot_agents/skills/"));
  expect(duplicated).toEqual([]);
  expect(
    Bun.file(path.join(windowsSkillsDir, "modern-web-guidance/SKILL.md")).size,
  ).toBe(0);
});

test("canonical personal skills catalog is non-empty and synced by Windows template", async () => {
  const canonicalSkills = [
    ...new Bun.Glob("*/SKILL.md").scanSync({ cwd: macSkills }),
  ];
  expect(canonicalSkills.length).toBeGreaterThan(20);
  expect(canonicalSkills.map((s) => s.replaceAll("\\", "/"))).toContain(
    "modern-web-guidance/SKILL.md",
  );

  const template = await Bun.file(skillsSyncTemplate).text();
  expect(template).toContain(
    'joinPath (dir .chezmoi.sourceDir) "dotfiles" "dot_agents" "skills"',
  );
  expect(template).toContain("sha256sum");
  expect(template).toContain(".chezmoi.destDir");
  expect(template).not.toContain(".chezmoi.homeDir");
  expect(template).toContain(String.raw`.agents\skills`);
  expect(template).toContain(
    String.raw`.local\state\chezmoi\agent-skills-manifest.txt`,
  );
  expect(template).toContain("-LiteralPath");
});

test("Windows dotfiles expose Claude and Gemini skill and guidance adapter symlinks", async () => {
  const adapters = [
    ["private_dot_claude/symlink_CLAUDE.md", "../AGENTS.md"],
    ["private_dot_claude/symlink_skills", "../.agents/skills"],
    ["private_dot_codex/symlink_AGENTS.md", "../AGENTS.md"],
    ["dot_gemini/symlink_GEMINI.md", "../AGENTS.md"],
    ["dot_gemini/config/symlink_skills", "../../.agents/skills"],
  ] as const;

  for (const [relativePath, expectedTarget] of adapters) {
    const content = await Bun.file(path.join(windowsRoot, relativePath)).text();
    expect(content.trim(), relativePath).toBe(expectedTarget);
  }
});

test("Windows winget shim script keeps ~/.local/bin before WinGet Links and mirrors portable CLIs", async () => {
  const template = await Bun.file(wingetShimTemplate).text();
  expect(template).toContain("@($agentBin, $localBin) + @($filtered)");
  expect(template).toContain(String.raw`Microsoft\WinGet\Packages`);
  for (const snippet of [
    "twpayne.chezmoi_*",
    "chezmoi.exe",
    "Anthropic.ClaudeCode_*",
    "claude.exe",
    "OpenAI.Codex_*",
    "codex.exe",
    "Oven-sh.Bun_*",
    "bun.exe",
    "Google.AntigravityCLI_*",
    "agy.exe",
    "Sidero.talosctl_*",
    "talosctl.exe",
  ]) {
    expect(template).toContain(snippet);
  }
});

test.skipIf(process.platform !== "win32")(
  "PowerShell skill sync tracks manifest outside ~/.agents/skills and preserves unmanaged dirs",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "skills-sync-ps-"));
    try {
      const sourceRepo = path.join(root, "repo");
      const sourceDotfilesSkills = path.join(
        sourceRepo,
        "dotfiles",
        "dot_agents",
        "skills",
      );
      const sourceWindows = path.join(sourceRepo, "dotfiles-windows");
      const destDir = path.join(root, "dest");
      const targetSkills = path.join(destDir, ".agents", "skills");
      const manifestFile = path.join(
        destDir,
        ".local",
        "state",
        "chezmoi",
        "agent-skills-manifest.txt",
      );

      await mkdir(path.join(sourceDotfilesSkills, "alpha"), {
        recursive: true,
      });
      await mkdir(path.join(sourceDotfilesSkills, "beta", "references"), {
        recursive: true,
      });
      await Bun.write(
        path.join(sourceDotfilesSkills, "alpha", "SKILL.md"),
        "# alpha\n",
      );
      await Bun.write(
        path.join(sourceDotfilesSkills, "beta", "SKILL.md"),
        "# beta\n",
      );
      await Bun.write(
        path.join(sourceDotfilesSkills, "beta", "references", "guide.md"),
        "# guide\n",
      );
      await mkdir(sourceWindows, { recursive: true });

      const rawTemplate = await Bun.file(skillsSyncTemplate).text();
      await Bun.write(path.join(sourceWindows, "sync.ps1.tmpl"), rawTemplate);

      // Seed an existing unmanaged synced/ skill and an empty unmanaged directory before first run.
      const unmanagedSkill = path.join(
        targetSkills,
        "synced",
        "local-custom",
        "SKILL.md",
      );
      const unmanagedEmptyDir = path.join(targetSkills, "synced", "empty-dir");
      await mkdir(path.dirname(unmanagedSkill), { recursive: true });
      await mkdir(unmanagedEmptyDir, { recursive: true });
      await Bun.write(unmanagedSkill, "# local custom\n");

      const runRenderedSync = async () => {
        const rendered = Bun.spawnSync(
          [
            "chezmoi",
            "--source",
            sourceWindows,
            "--destination",
            destDir,
            "execute-template",
          ],
          {
            stdin: new TextEncoder().encode(rawTemplate),
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          },
        );
        expect(
          rendered.exitCode,
          new TextDecoder().decode(rendered.stderr),
        ).toBe(0);

        const scriptPath = path.join(root, "run-sync.ps1");
        await Bun.write(scriptPath, rendered.stdout);
        const exec = Bun.spawnSync(
          [
            "powershell.exe",
            "-NoLogo",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            scriptPath,
          ],
          { stdout: "pipe", stderr: "pipe", windowsHide: true },
        );
        expect(exec.exitCode, new TextDecoder().decode(exec.stderr)).toBe(0);
      };

      // First run: no prior manifest -> copies canonical skills, keeps unmanaged synced/ & empty dir.
      await runRenderedSync();
      expect(
        await Bun.file(path.join(targetSkills, "alpha", "SKILL.md")).text(),
      ).toBe("# alpha\n");
      expect(
        await Bun.file(
          path.join(targetSkills, "beta", "references", "guide.md"),
        ).text(),
      ).toBe("# guide\n");
      expect(await Bun.file(unmanagedSkill).text()).toBe("# local custom\n");
      expect(await Bun.file(manifestFile).exists()).toBe(true);
      const firstManifestText = await Bun.file(manifestFile).text();
      const manifestLines = firstManifestText.trim().split(/\r?\n/);
      expect(manifestLines).toEqual([
        String.raw`alpha\SKILL.md`,
        String.raw`beta\references\guide.md`,
        String.raw`beta\SKILL.md`,
      ]);

      // Second run: remove `beta` from canonical source -> deletes only beta files & empty parents.
      await rm(path.join(sourceDotfilesSkills, "beta"), {
        recursive: true,
        force: true,
      });
      await runRenderedSync();

      expect(
        await Bun.file(path.join(targetSkills, "alpha", "SKILL.md")).exists(),
      ).toBe(true);
      expect(
        await Bun.file(path.join(targetSkills, "beta", "SKILL.md")).exists(),
      ).toBe(false);
      expect(
        await Bun.file(
          path.join(targetSkills, "beta", "references", "guide.md"),
        ).exists(),
      ).toBe(false);
      expect(await existsDir(path.join(targetSkills, "beta"))).toBe(false);
      expect(await Bun.file(unmanagedSkill).text()).toBe("# local custom\n");
      expect(await existsDir(unmanagedEmptyDir)).toBe(true);
      const secondManifestText = await Bun.file(manifestFile).text();
      expect(secondManifestText.trim().split(/\r?\n/)).toEqual([
        String.raw`alpha\SKILL.md`,
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
