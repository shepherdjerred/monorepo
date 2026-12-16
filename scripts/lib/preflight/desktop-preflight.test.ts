import { describe, expect, test } from "vitest";
import { checkDesktopMiseCompatibility } from "./desktop-mise.ts";
import {
  checkDockerTransport,
  formatDockerTransportError,
  runDesktopPreflight,
} from "./desktop-preflight.ts";
import { checkGithubDownloadCredentials } from "./github-download-credentials.ts";

describe("checkDesktopMiseCompatibility", () => {
  test("applies only to Windows and WSL", async () => {
    const result = await checkDesktopMiseCompatibility({
      platform: "darwin",
      env: {},
    });
    expect(result.status).toBe("not-wsl");
  });

  test("rejects Windows mise.exe or /mnt/c paths inside WSL", async () => {
    const exeResult = await checkDesktopMiseCompatibility({
      platform: "linux",
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      which: () => "/mnt/c/Users/Jerred/AppData/Local/mise/mise.exe",
    });
    expect(exeResult.status).toBe("incompatible");

    const envResult = await checkDesktopMiseCompatibility({
      platform: "linux",
      env: { MISE_DATA_DIR: String.raw`C:\Users\Jerred\AppData\Local\mise` },
      procVersion: "Linux version 6.6.0-microsoft-standard-WSL2",
      which: () => "/home/jerred/.local/bin/mise",
    });
    expect(envResult.status).toBe("incompatible");
  });

  test("flags an outdated Linux Mise before trying the repository lockfile", async () => {
    const commands: (readonly string[])[] = [];
    const result = await checkDesktopMiseCompatibility({
      platform: "linux",
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      which: () => "/home/jerred/.local/bin/mise",
      runCommand: async (command) => {
        commands.push(command);
        return { exitCode: 0, stdout: "2026.9.10 linux-x64", stderr: "" };
      },
    });
    expect(result).toMatchObject({ status: "incompatible", isWsl: true });
    expect(commands).toEqual([["/home/jerred/.local/bin/mise", "--version"]]);
  });

  test("uses a project-scoped offline query to check native Windows Mise", async () => {
    const commands: (readonly string[])[] = [];
    const seenOfflineValues: (string | undefined)[] = [];
    const misePath = String.raw`C:\Users\Jerred\AppData\Local\mise\mise.exe`;
    const result = await checkDesktopMiseCompatibility({
      platform: "win32",
      env: {},
      which: () => misePath,
      runCommand: async (command, env) => {
        commands.push(command);
        seenOfflineValues.push(env?.["MISE_OFFLINE"]);
        return {
          exitCode: 0,
          stdout: command.includes("--version")
            ? "2099.1.1 windows-x64"
            : "bun 1.4.5",
          stderr: "",
        };
      },
    });
    expect(result).toMatchObject({ status: "ok", isWsl: false, misePath });
    expect(commands[1]?.slice(3)).toEqual([
      "--locked",
      "ls",
      "--current",
      "--project",
      "--no-header",
      "bun",
    ]);
    expect(seenOfflineValues).toEqual([undefined, "1"]);
  });

  test("flags a failed lockfile query even with a current Mise binary", async () => {
    const result = await checkDesktopMiseCompatibility({
      platform: "win32",
      env: {},
      which: () => "mise.exe",
      runCommand: async (command) =>
        command.includes("--version")
          ? { exitCode: 0, stdout: "2099.1.1 windows-x64", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "cannot read mise.lock" },
    });
    expect(result).toMatchObject({
      status: "incompatible",
      detail: "Mise could not read the repository's locked Bun selection.",
    });
  });
});

describe("checkGithubDownloadCredentials", () => {
  test("uses only the scoped download credential", async () => {
    const requests: string[] = [];
    const result = await checkGithubDownloadCredentials({
      env: { GH_TOKEN: "mock-ambient-token" },
      fetch: async (url) => {
        requests.push(url);
        return new Response("");
      },
    });
    expect(result.status).toBe("missing");
    expect(requests).toEqual([]);
  });

  test("uses the fixed metadata URL without following redirects", async () => {
    const token = "mock-download-token";
    const result = await checkGithubDownloadCredentials({
      env: { GITHUB_DOWNLOAD_TOKEN: token, GH_TOKEN: "mock-ambient-token" },
      fetch: async (url, request) => {
        expect(url).toBe(
          "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest",
        );
        expect(new Headers(request.headers).get("authorization")).toBe(
          "Bearer " + token,
        );
        expect(request.redirect).toBe("error");
        return new Response(token, { status: 401 });
      },
    });
    expect(result.status).toBe("unauthenticated");
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test.each([
    { status: 200, remaining: "5", expected: "ready" },
    { status: 403, remaining: "5", expected: "forbidden" },
    { status: 403, remaining: "0", expected: "rate-limited" },
    { status: 429, remaining: "", expected: "rate-limited" },
    { status: 500, remaining: "", expected: "error" },
  ])("classifies HTTP $status with $remaining requests left", async (entry) => {
    const result = await checkGithubDownloadCredentials({
      env: { GITHUB_DOWNLOAD_TOKEN: "mock-download-token" },
      fetch: async () =>
        new Response(null, {
          status: entry.status,
          headers: { "x-ratelimit-remaining": entry.remaining },
        }),
    });
    expect(result.status).toBe(entry.expected);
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

  test("aggregates Mise, download credentials, and Docker independently", async () => {
    const report = await runDesktopPreflight({
      platform: "darwin",
      env: {},
      which: (exe) => "/usr/local/bin/" + exe,
      runCommand: async () => ({
        exitCode: 0,
        stdout: "28.0.1\n",
        stderr: "",
      }),
    });
    expect(report.mise.status).toBe("not-wsl");
    expect(report.credentials.status).toBe("missing");
    expect(report.dockerTransport.status).toBe("ready");
  });
});
