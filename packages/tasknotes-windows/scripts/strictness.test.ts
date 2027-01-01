import { copyFile, mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { resolveDotnetExecutable } from "./mise.ts";

const packageRoot = path.resolve(import.meta.dir, "..");
const repositoryRoot = path.resolve(packageRoot, "..", "..");

async function runDotnet(
  args: readonly string[],
  cwd: string,
): Promise<{ exitCode: number; output: string }> {
  const dotnet = await resolveDotnetExecutable(repositoryRoot);
  const proc = Bun.spawnSync([dotnet, ...args], {
    cwd,
    env: {
      ...Bun.env,
      DOTNET_MULTILEVEL_LOOKUP: "0",
      DOTNET_ROOT: path.dirname(dotnet),
      ...(process.platform === "linux"
        ? { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" }
        : {}),
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return {
    exitCode: proc.exitCode ?? 1,
    output: `${proc.stdout.toString()}\n${proc.stderr.toString()}`,
  };
}

describe("C#/XAML strictness negative fixtures", () => {
  test("dotnet build rejects seeded CA2213, CA1002, IDE0005, and IDE0044 violations", async () => {
    const tempRoot = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "tasknotes-csharp-strictness-")),
    );
    try {
      const projectDir = path.join(tempRoot, "pkg", "src", "Fixture");
      await mkdir(projectDir, { recursive: true });

      await Promise.all([
        copyFile(
          path.join(repositoryRoot, "Directory.Build.props"),
          path.join(tempRoot, "Directory.Build.props"),
        ),
        copyFile(
          path.join(repositoryRoot, ".globalconfig"),
          path.join(tempRoot, ".globalconfig"),
        ),
        copyFile(
          path.join(repositoryRoot, "CodeMetricsConfig.txt"),
          path.join(tempRoot, "CodeMetricsConfig.txt"),
        ),
        copyFile(
          path.join(packageRoot, ".editorconfig"),
          path.join(tempRoot, "pkg", ".editorconfig"),
        ),
        Bun.write(
          path.join(projectDir, "Fixture.csproj"),
          `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net11.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <GenerateDocumentationFile>true</GenerateDocumentationFile>
    <RestorePackagesWithLockFile>false</RestorePackagesWithLockFile>
  </PropertyGroup>
</Project>
`,
        ),
        Bun.write(
          path.join(projectDir, "Violations.cs"),
          `using System.Text;

namespace Fixture;

/// <summary>Seeded negative fixture for Roslyn strictness enforcement.</summary>
public sealed class LeakyOwner : IDisposable
{
    private SemaphoreSlim _gate = new(1, 1);

    /// <summary>Exposes generic List&lt;T&gt; to trigger CA1002.</summary>
    public List<string> Items() => _gate.CurrentCount > 0 ? [] : [];

    /// <summary>Intentionally omits _gate.Dispose() to trigger CA2213.</summary>
    public void Dispose() { }
}
`,
        ),
      ]);

      const result = await runDotnet(
        [
          "build",
          path.join(projectDir, "Fixture.csproj"),
          "--configuration",
          "Release",
          "--nologo",
        ],
        projectDir,
      );

      expect(result.exitCode, result.output).not.toBe(0);
      expect(result.output).toContain("error CA2213");
      expect(result.output).toContain("error CA1002");
      expect(result.output).toContain("error IDE0005");
      expect(result.output).toContain("error IDE0044");

      const styleResult = await runDotnet(
        [
          "format",
          "style",
          path.join(projectDir, "Fixture.csproj"),
          "--verify-no-changes",
          "--no-restore",
          "--verbosity",
          "minimal",
        ],
        projectDir,
      );
      expect(styleResult.exitCode, styleResult.output).not.toBe(0);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }, 60_000);

  test("csharpier check and xstyler --passive reject unformatted C# and XAML fixtures", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "tasknotes-format-strictness-"),
    );
    try {
      const badCs = path.join(tempRoot, "Unformatted.cs");
      const badXaml = path.join(tempRoot, "Unformatted.xaml");
      await Promise.all([
        Bun.write(
          badCs,
          "namespace Fixture{public sealed class Bad{public int X{get;set;}}}\n",
        ),
        Bun.write(
          badXaml,
          '<Grid   xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"><TextBlock   Text="hi"   Margin="4"/></Grid>\n',
        ),
      ]);

      const restore = await runDotnet(["tool", "restore"], packageRoot);
      expect(restore.exitCode).toBe(0);

      const csResult = await runDotnet(
        ["csharpier", "check", badCs],
        packageRoot,
      );
      expect(csResult.exitCode).not.toBe(0);

      const xamlResult = await runDotnet(
        ["xstyler", "--file", badXaml, "--passive", "--loglevel", "Minimal"],
        packageRoot,
      );
      expect(xamlResult.exitCode).not.toBe(0);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
