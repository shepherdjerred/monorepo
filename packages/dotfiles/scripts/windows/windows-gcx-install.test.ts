import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const windowsRoot = path.resolve(import.meta.dir, "../../../dotfiles-windows");
const gcxInstallerPath = path.join(
  windowsRoot,
  "run_onchange_install-gcx.ps1.tmpl",
);

test("Windows gcx installer pins v1.11.0, verifies checksums.txt, and installs real gcx.exe", async () => {
  const source = await Bun.file(gcxInstallerPath).text();
  expect(source).toContain("$GcxVersion = '1.11.0'");
  expect(source).toContain(
    "7caf646be5438aee5a492620ada5157a144a2d467331a76178d4d93c7341b8fd",
  );
  expect(source).toContain(
    "f204b13d6ec4c5b1977b3eb27f4be03434d28681366ef9fc914744753124cdee",
  );
  expect(source).toContain("https://github.com/grafana/gcx/releases/download");
  expect(source).toContain("gcx_${GcxVersion}_checksums.txt");
  expect(source).toContain("gcx_${GcxVersion}_windows_${Arch}.zip");
  expect(source).toContain(String.raw`'.local\bin'`);
  expect(source).toContain("'gcx.exe'");
  expect(source).not.toContain("gcx.cmd");
  expect(source).not.toContain("mise");
});

test.skipIf(process.platform !== "win32")(
  "Windows gcx installer rejects corrupt archives and extracts verified gcx.exe idempotently",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "gcx-install-test-"));
    let server: ReturnType<typeof Bun.serve> | undefined;
    try {
      const destDir = path.join(root, "dest");
      const srcDir = path.join(root, "src");
      await mkdir(srcDir, { recursive: true });

      // Compile a tiny native gcx.exe stub that reports version 1.11.0.
      const stubCs = path.join(srcDir, "Program.cs");
      const stubExe = path.join(srcDir, "gcx.exe");
      await Bun.write(
        stubCs,
        'class P { static void Main(string[] a) { System.Console.WriteLine("gcx version 1.11.0"); } }\n',
      );
      const cscPath = path.join(
        Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
        "Microsoft.NET",
        "Framework64",
        "v4.0.30319",
        "csc.exe",
      );
      const compile = Bun.spawnSync(
        [cscPath, "/nologo", `/out:${stubExe}`, stubCs],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(compile.exitCode, new TextDecoder().decode(compile.stderr)).toBe(
        0,
      );

      const arch = process.arch === "arm64" ? "arm64" : "amd64";
      const zipName = `gcx_1.11.0_windows_${arch}.zip`;
      const zipPath = path.join(root, zipName);
      const compress = Bun.spawnSync(
        [
          "powershell.exe",
          "-NoLogo",
          "-NoProfile",
          "-Command",
          `Compress-Archive -LiteralPath '${stubExe.replaceAll("'", "''")}' -DestinationPath '${zipPath.replaceAll("'", "''")}' -Force`,
        ],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(
        compress.exitCode,
        new TextDecoder().decode(compress.stderr),
      ).toBe(0);

      const zipBytes = await Bun.file(zipPath).bytes();
      const zipSha256 = createHash("sha256").update(zipBytes).digest("hex");
      const checksumsText = `${zipSha256}  ${zipName}\n`;

      let serveCorruptZip = true;
      let zipRequests = 0;
      server = Bun.serve({
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname.endsWith(`/${zipName}`)) {
            zipRequests += 1;
            return new Response(
              serveCorruptZip ? new Uint8Array([1, 2, 3]) : zipBytes,
            );
          }
          if (url.pathname.endsWith("/gcx_1.11.0_checksums.txt")) {
            return new Response(checksumsText);
          }
          return new Response("not found", { status: 404 });
        },
      });

      const template = await Bun.file(gcxInstallerPath).text();
      const rendered = Bun.spawnSync(
        [
          "chezmoi",
          "--source",
          windowsRoot,
          "--destination",
          destDir,
          "execute-template",
        ],
        {
          stdin: new TextEncoder().encode(template),
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      expect(rendered.exitCode, new TextDecoder().decode(rendered.stderr)).toBe(
        0,
      );

      const patchedScript = new TextDecoder()
        .decode(rendered.stdout)
        .replace(
          "https://github.com/grafana/gcx/releases/download/v$GcxVersion",
          `http://127.0.0.1:${String(server.port)}`,
        )
        .replaceAll(
          arch === "amd64"
            ? "7caf646be5438aee5a492620ada5157a144a2d467331a76178d4d93c7341b8fd"
            : "f204b13d6ec4c5b1977b3eb27f4be03434d28681366ef9fc914744753124cdee",
          zipSha256,
        );
      const scriptPath = path.join(root, "install-gcx.ps1");
      await Bun.write(scriptPath, patchedScript);

      const runPs = async () => {
        const proc = Bun.spawn(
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
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return { exitCode, stdout, stderr };
      };

      const installedExe = path.join(destDir, ".local", "bin", "gcx.exe");

      // 1. Corrupt archive fails checksum verification and does not create gcx.exe.
      const corruptRun = await runPs();
      expect(corruptRun.exitCode).not.toBe(0);
      expect(corruptRun.stderr).toContain("checksum mismatch");
      expect(await Bun.file(installedExe).exists()).toBe(false);

      // 2. Valid archive extracts real gcx.exe into ~/.local/bin/gcx.exe.
      serveCorruptZip = false;
      const validRun = await runPs();
      expect(validRun.exitCode, validRun.stderr).toBe(0);
      const fileInfo = await stat(installedExe);
      expect(fileInfo.isFile()).toBe(true);
      const versionRun = Bun.spawnSync([installedExe, "--version"], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(versionRun.exitCode).toBe(0);
      expect(new TextDecoder().decode(versionRun.stdout)).toContain("1.11.0");

      // 3. Re-running is idempotent and does not re-download.
      const requestsBeforeRerun = zipRequests;
      const rerun = await runPs();
      expect(rerun.exitCode, rerun.stderr).toBe(0);
      expect(zipRequests).toBe(requestsBeforeRerun);
    } finally {
      await server?.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
