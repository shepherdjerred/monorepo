import { describe, expect, it, vi } from "vitest";
import {
  buildFindPidsByCommandLineCommand,
  buildIsProcessRunningByNameCommand,
  buildProcessCommandLineCommand,
  findPidsByCommandLine,
  getProcessCommandLine,
  isProcessRunningByName,
  parsePidList,
  ProcessLookupError,
  type SyncSpawn,
} from "#protocol/process-lookup.ts";

const missingSpawn: SyncSpawn = () => {
  throw new Error('Executable not found in $PATH: "pgrep"');
};

const failedSpawn: SyncSpawn = () => ({
  exitCode: 2,
  stdout: "",
  stderr: "syntax error",
});

describe("cross-platform process lookup command generation", () => {
  it("generates PowerShell Get-CimInstance commands with env parameter passing on win32", () => {
    const marker = String.raw`-Dstorm.client.session=C:\Users\Me\AppData\Local\Temp\mc'$1\bootstrap.json`;
    const findQuery = buildFindPidsByCommandLineCommand(marker, "win32", {
      PATH: String.raw`C:\Windows\System32`,
    });
    expect(findQuery.cmd.slice(0, 4)).toEqual([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
    ]);
    expect(findQuery.cmd[4]).toContain("Get-CimInstance Win32_Process");
    expect(findQuery.cmd[4]).toContain("$env:MC_PROCESS_QUERY");
    // User/path content must never be interpolated into the PowerShell script.
    expect(findQuery.cmd[4]).not.toContain(marker);
    expect(findQuery.env?.["MC_PROCESS_QUERY"]).toBe(marker);

    const cmdlineQuery = buildProcessCommandLineCommand(4242, "win32");
    expect(cmdlineQuery.cmd).toEqual([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      '(Get-CimInstance Win32_Process -Filter "ProcessId = 4242").CommandLine',
    ]);

    const nameQuery = buildIsProcessRunningByNameCommand(
      "prismlauncher",
      "win32",
      {},
    );
    expect(nameQuery.cmd.slice(0, 4)).toEqual([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
    ]);
    expect(nameQuery.cmd[4]).toContain("Get-CimInstance Win32_Process");
    expect(nameQuery.cmd[4]).toContain("$env:MC_PROCESS_NAME");
    expect(nameQuery.env?.["MC_PROCESS_NAME"]).toBe("prismlauncher");
  });

  it("generates escaped pgrep and ps commands on POSIX platforms", () => {
    const findQuery = buildFindPidsByCommandLineCommand(
      "-Dstorm.client.session=/tmp/a.b[1]/bootstrap.json",
      "darwin",
    );
    expect(findQuery.cmd).toEqual([
      "pgrep",
      "-f",
      "--",
      String.raw`-Dstorm\.client\.session=/tmp/a\.b\[1\]/bootstrap\.json`,
    ]);

    expect(buildProcessCommandLineCommand(1234, "darwin").cmd).toEqual([
      "ps",
      "-p",
      "1234",
      "-o",
      "command=",
    ]);

    expect(
      buildIsProcessRunningByNameCommand("prismlauncher", "linux").cmd,
    ).toEqual(["pgrep", "-x", "--", "prismlauncher"]);
  });

  it("parses PID lists across CRLF/LF while deduplicating and excluding invalid or self PIDs", () => {
    expect(
      parsePidList("  101\r\n202\n101\n1\n0\n-5\nabc\n999\r\n\n", 999),
    ).toEqual([101, 202]);
  });
});

describe("cross-platform process lookup execution", () => {
  it("finds PIDs on win32 with windowsHide: true and parses CRLF output", () => {
    const spawnSync = vi.fn<SyncSpawn>(() => ({
      exitCode: 0,
      stdout: "1001\r\n2002\r\n555\r\n",
      stderr: "",
    }));
    const marker = String.raw`-Dstorm.client.session=C:\s.json`;
    const pids = findPidsByCommandLine(marker, {
      platform: "win32",
      selfPid: 555,
      spawnSync,
      env: {},
    });
    expect(pids).toEqual([1001, 2002]);
    expect(spawnSync).toHaveBeenCalledOnce();
    const [cmd, opts] = spawnSync.mock.calls[0] ?? [];
    expect(cmd?.[0]).toBe("powershell.exe");
    expect(opts?.windowsHide).toBe(true);
    expect(opts?.env?.["MC_PROCESS_QUERY"]).toBe(marker);
  });

  it("verifies POSIX pgrep candidates against ps command line", () => {
    const spawnSync = vi.fn<SyncSpawn>((cmd) => {
      if (cmd[0] === "pgrep") {
        return { exitCode: 0, stdout: "111\n222\n333\n", stderr: "" };
      }
      if (cmd[0] === "ps" && cmd[2] === "111") {
        return {
          exitCode: 0,
          stdout: "java -Dstorm.client.session=/tmp/mine/bootstrap.json\n",
          stderr: "",
        };
      }
      if (cmd[0] === "ps" && cmd[2] === "222") {
        return {
          exitCode: 0,
          stdout: "java -Dstorm.client.session=/tmp/other/bootstrap.json\n",
          stderr: "",
        };
      }
      return { exitCode: 1, stdout: "", stderr: "" };
    });
    const pids = findPidsByCommandLine(
      "-Dstorm.client.session=/tmp/mine/bootstrap.json",
      {
        platform: "darwin",
        selfPid: 999,
        spawnSync,
      },
    );
    expect(pids).toEqual([111]);
    expect(spawnSync).toHaveBeenCalledTimes(4);
  });

  it("returns empty or false when POSIX pgrep exits 1 (no matches)", () => {
    const spawnSync = vi.fn<SyncSpawn>(() => ({
      exitCode: 1,
      stdout: "",
      stderr: "",
    }));
    expect(
      findPidsByCommandLine("missing-marker", {
        platform: "darwin",
        spawnSync,
      }),
    ).toEqual([]);
    expect(
      isProcessRunningByName("prismlauncher", {
        platform: "darwin",
        spawnSync,
      }),
    ).toBe(false);
    expect(
      getProcessCommandLine(4242, {
        platform: "darwin",
        spawnSync,
      }),
    ).toBeNull();
  });

  it("checks process running by name on win32 and POSIX", () => {
    const winFound = vi.fn<SyncSpawn>(() => ({
      exitCode: 0,
      stdout: "8844\r\n",
      stderr: "",
    }));
    expect(
      isProcessRunningByName("prismlauncher", {
        platform: "win32",
        spawnSync: winFound,
        env: {},
      }),
    ).toBe(true);

    const winMissing = vi.fn<SyncSpawn>(() => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
    }));
    expect(
      isProcessRunningByName("prismlauncher", {
        platform: "win32",
        spawnSync: winMissing,
        env: {},
      }),
    ).toBe(false);

    const posixFound = vi.fn<SyncSpawn>(() => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
    }));
    expect(
      isProcessRunningByName("prismlauncher", {
        platform: "linux",
        spawnSync: posixFound,
      }),
    ).toBe(true);
  });

  it("throws typed ProcessLookupError when the lookup tool is missing or fails", () => {
    try {
      findPidsByCommandLine("marker", {
        platform: "darwin",
        spawnSync: missingSpawn,
      });
      expect.unreachable("expected ProcessLookupError");
    } catch (error) {
      expect(error).toBeInstanceOf(ProcessLookupError);
      if (error instanceof ProcessLookupError) {
        expect(error.code).toBe("tool-missing");
      }
    }

    try {
      findPidsByCommandLine("marker", {
        platform: "win32",
        spawnSync: failedSpawn,
        env: {},
      });
      expect.unreachable("expected ProcessLookupError");
    } catch (error) {
      expect(error).toBeInstanceOf(ProcessLookupError);
      if (error instanceof ProcessLookupError) {
        expect(error.code).toBe("tool-failed");
      }
    }
  });

  it("queries a live child process on the current host", async () => {
    const uniqueMarker = `mc-harness-lookup-${crypto.randomUUID()}`;
    const child = Bun.spawn(
      [process.execPath, "-e", "process.stdin.resume()", uniqueMarker],
      {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      },
    );
    try {
      const cmdline = getProcessCommandLine(child.pid);
      expect(cmdline).toContain(uniqueMarker);
      expect(findPidsByCommandLine(uniqueMarker)).toContain(child.pid);
    } finally {
      child.kill();
      await child.exited;
    }
  });
});
