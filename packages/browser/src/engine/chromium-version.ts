import { readdir } from "node:fs/promises";
import path from "node:path";

const VERSION_MANIFEST_RE = /^(\d+\.\d+\.\d+\.\d+)\.manifest$/u;
const VERSION_PROBE_TIMEOUT_MS = 5000;

async function readWindowsManifestVersion(
  executablePath: string,
): Promise<string | null> {
  let entries: string[];
  try {
    entries = await readdir(path.dirname(executablePath));
  } catch {
    return null;
  }
  const versions: string[] = [];
  for (const entry of entries) {
    const match = VERSION_MANIFEST_RE.exec(entry);
    if (match?.[1] !== undefined) versions.push(match[1]);
  }
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return versions[0] ?? null;
}

async function readProcessVersion(
  proc: ReturnType<typeof Bun.spawn>,
): Promise<string | null> {
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // Process already exited.
    }
  }, VERSION_PROBE_TIMEOUT_MS);
  try {
    const stdout = proc.stdout;
    const out =
      stdout !== undefined && typeof stdout !== "number"
        ? await new Response(stdout).text()
        : "";
    await proc.exited;
    const match = /(\d+\.\d+\.\d+\.\d+)/u.exec(out);
    return match?.[1] ?? (out.trim() || null);
  } finally {
    clearTimeout(timer);
  }
}

async function probeWindowsFileVersion(
  executablePath: string,
): Promise<string | null> {
  const env: Record<string, string | undefined> = {
    BROWSER_VERSION_TARGET: executablePath,
  };
  for (const [key, value] of Object.entries(Bun.env)) {
    if (typeof value === "string") env[key] = value;
  }
  const proc = Bun.spawn(
    [
      "powershell",
      "-NoProfile",
      "-Command",
      "(Get-Item -LiteralPath $env:BROWSER_VERSION_TARGET).VersionInfo.ProductVersion",
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env,
    },
  );
  return readProcessVersion(proc);
}

export async function probeChromiumVersion(
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  try {
    if (platform === "win32") {
      // On Windows, `chrome.exe --version` launches a GUI browser window and
      // never prints a version or exits. Read the adjacent `<ver>.manifest`
      // file first, falling back to the PE FileVersion metadata.
      const fromManifest = await readWindowsManifestVersion(executablePath);
      return fromManifest ?? (await probeWindowsFileVersion(executablePath));
    }
    const proc = Bun.spawn([executablePath, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    return await readProcessVersion(proc);
  } catch {
    return null;
  }
}
