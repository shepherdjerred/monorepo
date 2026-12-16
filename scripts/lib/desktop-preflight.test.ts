import { describe, expect, test } from "vitest";
import {
  checkDockerTransport,
  checkWorkstationCredentials,
  checkWslMiseCompatibility,
  formatDockerTransportError,
  runDesktopPreflight,
} from "./desktop-preflight.ts";

describe("checkWslMiseCompatibility", () => {
  test("reports not-wsl outside WSL", async () => {
    const result = await checkWslMiseCompatibility({
      platform: "win32",
      env: {},
    });
    expect(result).toEqual({
      status: "not-wsl",
      isWsl: false,
      detail: "Not running inside WSL.",
    });
  });

  test("rejects Windows mise.exe or /mnt/c paths inside WSL", async () => {
    const exeResult = await checkWslMiseCompatibility({
      platform: "linux",
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      which: () => "/mnt/c/Users/Jerred/AppData/Local/mise/mise.exe",
    });
    expect(exeResult.status).toBe("incompatible");

    const envResult = await checkWslMiseCompatibility({
      platform: "linux",
      env: { MISE_DATA_DIR: String.raw`C:\Users\Jerred\AppData\Local\mise` },
      procVersion: "Linux version 6.6.0-microsoft-standard-WSL2",
      which: () => "/home/jerred/.local/bin/mise",
    });
    expect(envResult.status).toBe("incompatible");
  });

  test("passes when Linux mise is resolved in WSL", async () => {
    const result = await checkWslMiseCompatibility({
      platform: "linux",
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      which: () => "/home/jerred/.local/bin/mise",
    });
    expect(result).toMatchObject({
      status: "ok",
      isWsl: true,
      misePath: "/home/jerred/.local/bin/mise",
    });
  });
});

describe("checkWorkstationCredentials", () => {
  test("never runs op whoami and never echoes secrets in diagnostics", async () => {
    const commands: (readonly string[])[] = [];
    const secretToken = "ops_secret_value_should_never_appear";
    const result = await checkWorkstationCredentials({
      env: { OP_SERVICE_ACCOUNT_TOKEN: secretToken },
      which: () => "/usr/local/bin/op",
      runCommand: async (command) => {
        commands.push(command);
        return {
          exitCode: 1,
          stdout: "",
          stderr: `[ERROR] 401 unauthorized for token ${secretToken}`,
        };
      },
    });

    expect(commands).toEqual([["op", "vault", "list", "--format=json"]]);
    expect(commands.flat()).not.toContain("whoami");
    expect(result.status).toBe("locked-or-unauthenticated");
    expect(result.hasServiceAccountToken).toBe(true);
    expect(result.detail).not.toContain(secretToken);
    expect(result.detail).toContain("[REDACTED_TOKEN]");
  });

  test("reports binary-missing and ready states cleanly", async () => {
    const missing = await checkWorkstationCredentials({
      env: {},
      which: () => null,
    });
    expect(missing.status).toBe("binary-missing");

    const ready = await checkWorkstationCredentials({
      env: {},
      which: () => "/usr/local/bin/op",
      runCommand: async () => ({ exitCode: 0, stdout: "[]", stderr: "" }),
    });
    expect(ready).toEqual({
      status: "ready",
      hasServiceAccountToken: false,
      detail: "1Password CLI vault probe succeeded.",
    });
  });
});

describe("checkDockerTransport", () => {
  test("distinguishes binary-missing, pipe-or-socket-refused, daemon-stopped, and ready", async () => {
    const missing = await checkDockerTransport({
      which: () => null,
    });
    expect(missing.status).toBe("binary-missing");

    const refusedPipe = await checkDockerTransport({
      env: { DOCKER_HOST: "npipe:////./pipe/dockerDesktopLinuxEngine" },
      which: () =>
        String.raw`C:\Program Files\Docker\Docker\resources\bin\docker.exe`,
      runCommand: async () => ({
        exitCode: 1,
        stdout: "",
        stderr:
          'error during connect: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/version": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.',
      }),
    });
    expect(refusedPipe.status).toBe("pipe-or-socket-refused");
    if (refusedPipe.status !== "ready") {
      expect(formatDockerTransportError(refusedPipe)).toContain(
        "pipe-or-socket-refused",
      );
    }

    const refusedSocket = await checkDockerTransport({
      which: () => "/usr/bin/docker",
      runCommand: async () => ({
        exitCode: 1,
        stdout: "",
        stderr:
          "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock",
      }),
    });
    expect(refusedSocket.status).toBe("pipe-or-socket-refused");

    const stopped = await checkDockerTransport({
      which: () => "/usr/bin/docker",
      runCommand: async () => ({
        exitCode: 1,
        stdout: "",
        stderr:
          "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
      }),
    });
    expect(stopped.status).toBe("daemon-stopped");

    const ready = await checkDockerTransport({
      which: () => "/usr/bin/docker",
      runCommand: async () => ({
        exitCode: 0,
        stdout: "28.0.1\n",
        stderr: "",
      }),
    });
    expect(ready).toEqual({
      status: "ready",
      serverVersion: "28.0.1",
      detail: "Docker daemon reachable (server 28.0.1).",
    });
  });

  test("aggregates all three preflight probes in runDesktopPreflight", async () => {
    const report = await runDesktopPreflight({
      platform: "darwin",
      env: {},
      which: (exe) => `/usr/local/bin/${exe}`,
      runCommand: async (cmd) =>
        cmd[0] === "op"
          ? { exitCode: 0, stdout: "[]", stderr: "" }
          : { exitCode: 0, stdout: "28.0.1\n", stderr: "" },
    });
    expect(report.wslMise.status).toBe("not-wsl");
    expect(report.credentials.status).toBe("ready");
    expect(report.dockerTransport.status).toBe("ready");
  });
});
