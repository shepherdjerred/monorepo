import {
  DiscordLoginError,
  discordGatewayFailure,
} from "#lib/discord/login-failure.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  daemonRunning,
  pathExists,
  pidAlive,
} from "@shepherdjerred/unix-socket-daemon";
import {
  awaitDiscordDaemonReady,
  discordDaemonLogPath,
  formatMissingDiscordTokenMessage,
  hasAutoStartDiscordTokens,
} from "#lib/discord/spawn.ts";
import { formatDiscordStartHint } from "#lib/discord/client.ts";
import {
  attachRunningDaemon,
  shutdownUnixDaemon,
} from "#lib/unix-daemon-client.ts";

describe("discord daemon spawn helpers", () => {
  let tempDir = "";

  afterEach(async () => {
    if (tempDir !== "") {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  test("detects whether auto-start Discord tokens are present", () => {
    expect(hasAutoStartDiscordTokens({})).toBe(false);
    expect(hasAutoStartDiscordTokens({ DISCORD_BOT_TOKEN: "" })).toBe(false);
    expect(hasAutoStartDiscordTokens({ DISCORD_BOT_TOKEN: "bot-token" })).toBe(
      true,
    );
    expect(
      hasAutoStartDiscordTokens({ DISCORD_USER_TOKEN: "user-token" }),
    ).toBe(true);
  });

  test("awaitDiscordDaemonReady reports early child exit with log path", async () => {
    await expect(awaitDiscordDaemonReady(() => 1, 1000)).rejects.toThrow(
      `Daemon exited early with code 1. Logs: ${discordDaemonLogPath()}`,
    );
  });

  test("awaitDiscordDaemonReady names the login failure behind the exit code", async () => {
    const failure = new DiscordLoginError("session-expired");
    await expect(
      awaitDiscordDaemonReady(() => failure.exitCode, 1000),
    ).rejects.toThrow("Discord login failed [session-expired]");
  });

  test.each([
    [
      Object.assign(new Error("An invalid token"), { code: "TOKEN_INVALID" }),
      "session-expired",
    ],
    [Object.assign(new Error("connect"), { code: "ECONNRESET" }), "network"],
    [new Error("request with fixture-token"), "unknown"],
  ])("classifies a refused gateway login %#", (error, reason) => {
    expect(discordGatewayFailure(error)).toBe(reason);
  });

  test("formats platform-specific workstation secret enrollment commands", () => {
    expect(formatMissingDiscordTokenMessage("win32")).toContain(
      "pwsh scripts/onepassword/enroll-workstation-secret.ps1 -Service monorepo-workstation-discord-bot-token",
    );
    expect(formatMissingDiscordTokenMessage("win32")).toContain(
      "pwsh scripts/onepassword/enroll-workstation-secret.ps1 -Service monorepo-workstation-discord-user-token",
    );
    expect(formatMissingDiscordTokenMessage("darwin")).toContain(
      "swift scripts/onepassword/enroll-workstation-secret.swift --service monorepo-workstation-discord-bot-token",
    );
    expect(formatDiscordStartHint("win32")).toContain(
      "pwsh scripts/onepassword/enroll-workstation-secret.ps1 -Service monorepo-workstation-discord-bot-token",
    );
  });

  test("discord daemon status cleans leftover dead state.json and daemon.sock", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "toolkit-discord-stale-"));
    const deadChild = Bun.spawn([process.execPath, "-e", ""], {
      windowsHide: true,
    });
    await deadChild.exited;

    const socketPath = path.join(tempDir, "daemon.sock");
    const statePath = path.join(tempDir, "state.json");
    await writeFile(socketPath, "dead-socket", "utf8");
    await writeFile(
      statePath,
      JSON.stringify({
        pid: deadChild.pid,
        startedAt: "2026-06-12T00:00:00.000Z",
        ttlSeconds: 3600,
        identities: {},
      }),
      "utf8",
    );

    const statusProc = Bun.spawn(
      [
        process.execPath,
        path.join(import.meta.dir, "../../src/index.ts"),
        "discord",
        "daemon",
        "status",
      ],
      {
        env: {
          PATH: Bun.env["PATH"],
          HOME: tempDir,
          TOOLKIT_DISCORD_DIR: tempDir,
          DISCORD_BOT_TOKEN: "fixture-bot-token",
          DISCORD_USER_TOKEN: "fixture-user-token",
        },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [stdout, code] = await Promise.all([
      new Response(statusProc.stdout).text(),
      statusProc.exited,
    ]);

    expect(code).toBe(1);
    expect(stdout).toContain("Discord daemon is not running.");
    expect(await pathExists(socketPath)).toBe(false);
    expect(await pathExists(statePath)).toBe(false);
  });

  test("attachRunningDaemon fails loudly when a live matching daemon stays unresponsive", async () => {
    const marker = "discord-attach-unresponsive-fixture";
    const sleeper = Bun.spawn(
      [process.execPath, "-e", `await Bun.sleep(30_000); /* ${marker} */`],
      { windowsHide: true },
    );
    try {
      await expect.poll(() => daemonRunning(sleeper.pid, marker)).toBe(true);
      await expect(
        attachRunningDaemon({
          label: "Discord daemon",
          marker,
          readState: () => Promise.resolve({ pid: sleeper.pid }),
          probeStatus: () => Promise.resolve(null),
          settleMs: 120,
        }),
      ).rejects.toThrow(/is running but unresponsive/);
    } finally {
      sleeper.kill();
      await sleeper.exited;
    }
  });

  test("shutdownUnixDaemon stops the responding statusPid even when saved state is missing", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "toolkit-daemon-stop-"));
    const socketPath = path.join(tempDir, "daemon.sock");
    const statePath = path.join(tempDir, "state.json");
    const lockPath = `${socketPath}.lock`;
    await writeFile(socketPath, "placeholder", "utf8");

    const marker = "discord-shutdown-missing-state-fixture";
    const sleeper = Bun.spawn(
      [process.execPath, "-e", `await Bun.sleep(30_000); /* ${marker} */`],
      { windowsHide: true },
    );
    try {
      await expect.poll(() => daemonRunning(sleeper.pid, marker)).toBe(true);
      await shutdownUnixDaemon({
        lockPath,
        socketPath,
        statePath,
        marker,
        waitMs: 120,
        readState: () => Promise.resolve(null),
        probeStatus: () => Promise.resolve({ pid: sleeper.pid }),
      });
      expect(pidAlive(sleeper.pid)).toBe(false);
      expect(await pathExists(socketPath)).toBe(false);
    } finally {
      if (sleeper.exitCode === null) {
        sleeper.kill();
      }
      await sleeper.exited;
    }
  });
});
