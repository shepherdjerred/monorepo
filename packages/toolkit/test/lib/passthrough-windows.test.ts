import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import {
  resolvePassthroughExecutable,
  spawnPassthroughInvocation,
} from "#lib/passthrough.ts";
import { useTempDirectories } from "#test/support/temp-directories.ts";

const makeTempDir = useTempDirectories("toolkit-win-pt-");

test.runIf(process.platform === "win32")(
  "Windows passthrough preserves arguments, environment, streams, and exit status",
  async () => {
    const modulePath = new URL("../../src/lib/passthrough.ts", import.meta.url)
      .href;
    const program = `
      import { runPassthrough } from ${JSON.stringify(modulePath)};
      process.exit(await runPassthrough({
        executable: process.execPath,
        args: ["-e", "console.log(process.argv[1]); console.log(process.env.PASSTHROUGH_TEST); console.error('child stderr'); process.exit(23)", "a b --literal"],
        env: { ...process.env, PASSTHROUGH_TEST: "inherited value" },
      }));
    `;
    const child = Bun.spawn([process.execPath, "-e", program], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(status).toBe(23);
    expect(stdout).toBe("a b --literal\ninherited value\n");
    expect(stderr).toBe("child stderr\n");
  },
);

test.runIf(process.platform === "win32")(
  "unwraps mise .cmd shims via mise which (honoring cwd) and preserves multiline args",
  async () => {
    const root = await makeTempDir();
    const miseShimDir = path.join(root, "mise", "shims");
    const miseBinDir = path.join(root, "mise-bin");
    const projectDir = path.join(root, "project");
    await mkdir(miseShimDir, { recursive: true });
    await mkdir(miseBinDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });

    // A .cmd shim under \mise\shims\ (and another identified only by header)
    const shimPath = path.join(miseShimDir, "fake-bun.cmd");
    await writeFile(
      shimPath,
      "@echo off\r\nrem mise generated shim\r\necho SHOULD_NOT_RUN\r\nexit /b 99\r\n",
    );

    const cwdMarker = path.join(root, "mise-cwd.txt");
    const miseCmd = path.join(miseBinDir, "mise.cmd");
    await writeFile(
      miseCmd,
      `@echo off\r\nif "%1"=="which" if "%2"=="fake-bun" (\r\n  echo %CD%> "${cwdMarker}"\r\n  echo ${process.execPath}\r\n  exit /b 0\r\n)\r\nexit /b 1\r\n`,
    );

    const env = {
      ...Bun.env,
      PATH: `${miseShimDir}${path.delimiter}${miseBinDir}${path.delimiter}${Bun.env["PATH"] ?? ""}`,
    };

    const resolved = await resolvePassthroughExecutable(
      { executable: "fake-bun", args: [], env },
      { cwd: projectDir },
    );
    expect(resolved).toBe(process.execPath);
    const markerText = await Bun.file(cwdMarker).text();
    expect(markerText.trim()).toBe(projectDir);

    // Header-detected mise shim outside \mise\shims\
    const customDir = path.join(root, "custom-shims");
    await mkdir(customDir, { recursive: true });
    const headerShim = path.join(customDir, "fake-bun.cmd");
    await writeFile(
      headerShim,
      "rem mise generated shim\r\necho SHOULD_NOT_RUN\r\nexit /b 99\r\n",
    );
    const outFile = path.join(root, "args.json");
    const multiline = "line one\nline two\r\nline three";
    const status = await spawnPassthroughInvocation(
      {
        executable: "fake-bun",
        args: [
          "-e",
          `require("node:fs").writeFileSync(${JSON.stringify(outFile)}, JSON.stringify(process.argv.slice(1)))`,
          multiline,
        ],
        env: {
          ...Bun.env,
          PATH: `${customDir}${path.delimiter}${miseBinDir}${path.delimiter}${Bun.env["PATH"] ?? ""}`,
        },
      },
      { cwd: projectDir },
    );
    expect(status).toBe(0);
    expect(JSON.parse(await Bun.file(outFile).text())).toEqual([multiline]);
  },
);

test.runIf(process.platform === "win32")(
  "fails loudly when passing multiline args through a non-mise .cmd/.bat shim",
  async () => {
    const root = await makeTempDir();
    const binDir = path.join(root, "bin");
    await mkdir(binDir, { recursive: true });
    const batchPath = path.join(binDir, "plain-tool.cmd");
    await writeFile(batchPath, "@echo off\r\necho plain %*\r\n");

    await expect(
      spawnPassthroughInvocation({
        executable: "plain-tool",
        args: ["submit", "--body", "first line\nsecond line"],
        env: { ...Bun.env, PATH: binDir },
      }),
    ).rejects.toThrow(new RegExp(batchPath.replaceAll("\\", String.raw`\\`)));
  },
);
