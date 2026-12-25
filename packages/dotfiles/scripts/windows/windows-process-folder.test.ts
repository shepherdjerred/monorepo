import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";

const profile = path.resolve(
  import.meta.dirname,
  "../../../dotfiles-windows/Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
);
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const ResultSchema = z.object({
  folder: z.string(),
  registry: z.string(),
  long: z.string(),
  longLocation: z.string(),
  errors: z.number(),
});

test.skipIf(process.platform !== "win32")(
  "PowerShell keeps its process folder on the current location for Herdr",
  async () => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "process-folder-")),
    );
    try {
      const folder = path.join(root, "checkout");
      // Longer than Windows accepts as a process folder.
      const long = path.join(
        root,
        ...Array.from({ length: 10 }, () => "d".repeat(30)),
      );
      await mkdir(folder);
      await mkdir(long, { recursive: true });
      const text = await Bun.file(profile).text();
      const start = text.indexOf(
        "$ExecutionContext.SessionState.InvokeCommand.LocationChangedAction",
      );
      const end = text.indexOf("function turbo_cache_local", start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const script = `${text.slice(start, end)}
$ErrorActionPreference = 'Stop'
$result = @{ errors = 0 }
Set-Location ${quote(folder)}; $result.folder = [Environment]::CurrentDirectory
Set-Location HKCU:\\Software; $result.registry = [Environment]::CurrentDirectory
try { Set-Location ${quote(long)} } catch { $result.errors++ }
$result.long = [Environment]::CurrentDirectory
$result.longLocation = $PWD.ProviderPath
$result | ConvertTo-Json -Compress`;
      const result = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", script], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(ResultSchema.parse(JSON.parse(result.stdout.toString()))).toEqual({
        folder,
        registry: folder,
        long: folder,
        longLocation: long,
        errors: 0,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
