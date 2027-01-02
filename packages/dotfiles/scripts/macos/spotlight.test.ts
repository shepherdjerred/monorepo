import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const templateFile = path.resolve(
  import.meta.dir,
  "../../run_after_configure-spotlight.sh.tmpl",
);

const spotlightTemplateRenderer = String.raw`package main

import (
	"encoding/json"
	"io"
	"os"
	"text/template"
)

func main() {
	var payload map[string]any
	if err := json.Unmarshal([]byte(os.Args[1]), &payload); err != nil {
		panic(err)
	}
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		panic(err)
	}
	t := template.Must(template.New("spotlight").Option("missingkey=error").Parse(string(raw)))
	if err := t.Execute(os.Stdout, payload); err != nil {
		panic(err)
	}
}
`;

const scratchDirs: string[] = [];
let compilerDir = "";
let rendererBin = "";
let templateSource = "";

function findGoBinary(): string {
  const direct = Bun.which("go");
  if (direct !== null) return direct;
  const mise = Bun.spawnSync(["mise", "which", "go"], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const resolved = new TextDecoder().decode(mise.stdout).trim();
  if (mise.exitCode === 0 && resolved.length > 0) return resolved;
  throw new Error("go executable not found");
}

beforeAll(async () => {
  if (process.platform === "win32") return;
  [compilerDir, templateSource] = await Promise.all([
    mkdtemp(path.join(tmpdir(), "spotlight-tmpl-renderer-")),
    Bun.file(templateFile).text(),
  ]);
  rendererBin = path.join(compilerDir, "render-spotlight");
  await Bun.write(
    path.join(compilerDir, "go.mod"),
    "module spotlighttmpltest\n\ngo 1.24\n",
  );
  await Bun.write(path.join(compilerDir, "main.go"), spotlightTemplateRenderer);
  const compiled = Bun.spawnSync(
    [findGoBinary(), "build", "-o", rendererBin, "main.go"],
    {
      cwd: compilerDir,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  if (compiled.exitCode !== 0) {
    throw new Error(new TextDecoder().decode(compiled.stderr));
  }
}, 30_000);

afterAll(async () => {
  if (compilerDir.length > 0) {
    await rm(compilerDir, { recursive: true, force: true });
  }
});

afterEach(async () => {
  await Promise.all(
    scratchDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function renderTemplate(os: "darwin" | "linux"): string {
  const res = Bun.spawnSync(
    [rendererBin, JSON.stringify({ chezmoi: { os } })],
    {
      stdin: new TextEncoder().encode(templateSource),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  if (res.exitCode !== 0) {
    throw new Error(new TextDecoder().decode(res.stderr));
  }
  return new TextDecoder().decode(res.stdout);
}

async function runSpotlightScript(options: {
  mdutilStatus: string;
  sudoBehavior: "ok" | "password-required";
}) {
  const work = await mkdtemp(path.join(tmpdir(), "spotlight-exec-"));
  scratchDirs.push(work);
  const binDir = path.join(work, "bin");
  const logFile = path.join(work, "calls.log");
  await mkdir(binDir, { recursive: true });
  await Bun.write(logFile, "");

  const mdutilMock = path.join(binDir, "mdutil");
  await Bun.write(
    mdutilMock,
    `#!/bin/bash\nprintf 'mdutil %s\\n' "$*" >> "$SPOTLIGHT_TEST_LOG"\nprintf '%s\\n' "$SPOTLIGHT_MDUTIL_STATUS"\n`,
  );
  await chmod(mdutilMock, 0o700);

  const sudoMock = path.join(binDir, "sudo");
  const sudoScript =
    options.sudoBehavior === "ok"
      ? `#!/bin/bash\nprintf 'sudo %s\\n' "$*" >> "$SPOTLIGHT_TEST_LOG"\nexit 0\n`
      : `#!/bin/bash\nprintf 'sudo %s\\n' "$*" >> "$SPOTLIGHT_TEST_LOG"\nprintf 'sudo: a password is required\\n' >&2\nexit 1\n`;
  await Bun.write(sudoMock, sudoScript);
  await chmod(sudoMock, 0o700);

  const scriptPath = path.join(work, "spotlight.sh");
  await Bun.write(scriptPath, renderTemplate("darwin"));

  const run = Bun.spawnSync(["/bin/bash", scriptPath], {
    env: {
      PATH: `${binDir}:/usr/bin:/bin`,
      HOME: work,
      SPOTLIGHT_TEST_LOG: logFile,
      SPOTLIGHT_MDUTIL_STATUS: options.mdutilStatus,
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  const rawCalls = await Bun.file(logFile).text();
  return {
    exitCode: run.exitCode,
    stdout: new TextDecoder().decode(run.stdout),
    stderr: new TextDecoder().decode(run.stderr),
    calls: rawCalls.trim(),
  };
}

describe.skipIf(process.platform === "win32")(
  "run_after_configure-spotlight.sh.tmpl",
  () => {
    test("renders empty output on non-darwin hosts", () => {
      expect(renderTemplate("linux")).toBe("");
    });

    test("skips sudo when no mounted volume has indexing enabled", async () => {
      const result = await runSpotlightScript({
        mdutilStatus:
          "/:\n\tIndexing disabled.\n/Volumes/Backup:\n\tIndexing and searching disabled.",
        sudoBehavior: "password-required",
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
      expect(result.calls).toBe("mdutil -as");
    });

    test("disables indexing when a secondary volume still has it enabled", async () => {
      const result = await runSpotlightScript({
        mdutilStatus:
          "/:\n\tIndexing disabled.\n/Volumes/Work:\n\tIndexing enabled.",
        sudoBehavior: "ok",
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        "spotlight: disabled indexing on all volumes",
      );
      expect(result.stderr).toBe("");
      expect(result.calls).toBe("mdutil -as\nsudo -n mdutil -a -i off");
    });

    test("prints the manual command when sudo requires a password", async () => {
      const result = await runSpotlightScript({
        mdutilStatus: "/:\n\tIndexing enabled.",
        sudoBehavior: "password-required",
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("sudo: a password is required");
      expect(result.stderr).toContain("run 'sudo mdutil -a -i off'");
      expect(result.calls).toBe("mdutil -as\nsudo -n mdutil -a -i off");
    });
  },
);
