import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { awaitDaemonReady, daemonLogPath } from "#lib/mc/spawn.ts";

describe("awaitDaemonReady", () => {
  test("includes stderr in error when daemon exits early with output", async () => {
    await expect(
      awaitDaemonReady(
        () => 1,
        () => "Cannot find module 'foo'\n",
      ),
    ).rejects.toThrow(
      "mc daemon exited early with code 1: Cannot find module 'foo'",
    );
  });

  test("falls back to log path when daemon exits early with no stderr", async () => {
    await expect(
      awaitDaemonReady(
        () => 2,
        () => "   ",
      ),
    ).rejects.toThrow(
      `mc daemon exited early with code 2: Logs: ${daemonLogPath()}`,
    );
  });

  test.runIf(process.platform === "win32")(
    "detached daemon with windowsHide: true spawns child console binaries without a console window",
    async () => {
      const markerPath = path.join(
        os.tmpdir(),
        `toolkit-winhide-${crypto.randomUUID()}.json`,
      );
      const innerScript = [
        'import { dlopen, FFIType } from "bun:ffi";',
        'const k32 = dlopen("kernel32.dll", { GetConsoleWindow: { args: [], returns: FFIType.u64 } });',
        "const parentHwnd = Number(k32.symbols.GetConsoleWindow());",
        'const childCode = \'import { dlopen, FFIType } from "bun:ffi"; const k = dlopen("kernel32.dll", { GetConsoleWindow: { args: [], returns: FFIType.u64 } }); console.log(Number(k.symbols.GetConsoleWindow()));\';',
        'const child = Bun.spawn([process.execPath, "-e", childCode], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });',
        "const childHwnd = Number((await new Response(child.stdout).text()).trim());",
        `await Bun.write(${JSON.stringify(markerPath)}, JSON.stringify({ parentHwnd, childHwnd }));`,
      ].join("\n");

      const daemon = Bun.spawn([process.execPath, "-e", innerScript], {
        detached: true,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
      daemon.unref();

      try {
        let content: string | null = null;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (await Bun.file(markerPath).exists()) {
            content = await Bun.file(markerPath).text();
            break;
          }
          await Bun.sleep(100);
        }
        expect(content).not.toBeNull();
        expect(JSON.parse(content ?? "{}")).toEqual({
          parentHwnd: 0,
          childHwnd: 0,
        });
      } finally {
        await rm(markerPath, { force: true });
      }
    },
  );
});
