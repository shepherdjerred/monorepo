import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  executeSandboxedBash,
  executeSandboxedPython,
  executeSandboxedTypeScript,
} from "#src/brain/bash-tool.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { validateHostCliRequest } from "#src/node/broker-executors.ts";
import {
  LocalJobsSeatbeltTarget,
  buildSeatbeltProfile,
  resolveSeatbeltSessionDir,
  type ExecOptions,
  type ExecutionTarget,
} from "#src/node/seatbelt-target.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-sec-test-");

describe("hardened Seatbelt profile and broker-executors containment", () => {
  it("generates inline deny-default-write Seatbelt profile blocking vault, browser sockets, loopback ports, and process-info", async () => {
    const dir = await makeTempDir();
    const config = await loadDaemonConfig({ irisHome: dir });
    const slugSessionDir = path.join(
      config.chatsDir,
      "topics",
      "2026-12-29-stronglifts-520c",
    );
    const profile = await buildSeatbeltProfile(config, slugSessionDir);
    const mcDir = path.join(os.homedir(), ".toolkit", "mc");
    const browserDir = path.join(os.homedir(), ".toolkit", "browser");
    const discordDir = path.join(os.homedir(), ".toolkit", "discord");

    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain(
      '(deny file-read* (subpath "/var/lib/iris-vault"))',
    );
    expect(profile).toContain(
      '(deny file-read* (subpath "/private/var/lib/iris-vault"))',
    );
    expect(profile).toContain(
      '(deny network-outbound (remote unix-socket (subpath "/private/var/run/iris-vault")))',
    );
    expect(profile).toContain(
      '(deny network-outbound (remote unix-socket (literal "/private/var/run/tailscaled.socket")))',
    );
    expect(profile).toContain(
      '(deny network-outbound (remote ip "localhost:8445"))',
    );
    expect(profile).toContain("(deny process-info* (target others))");
    expect(profile).toContain(
      `(allow network-outbound (remote unix-socket (literal "${config.brokerSocketPath}")))`,
    );
    // Allows writes inside resolved topic slug dir and workspace
    expect(profile).toContain(
      `(allow file-write* (subpath "${config.workspaceDir}"))`,
    );
    expect(profile).toContain(
      `(allow file-write* (subpath "${slugSessionDir}"))`,
    );
    // Keeps the session daemons strictly read+write+socket denied: a direct
    // connection to any would skip the broker's approval.
    for (const daemonDir of [browserDir, mcDir, discordDir]) {
      expect(profile).not.toContain(
        `(allow file-write* (subpath "${daemonDir}"))`,
      );
      expect(profile).toContain(`(deny file-read* (subpath "${daemonDir}"))`);
      expect(profile).toContain(`(deny file-write* (subpath "${daemonDir}"))`);
      expect(profile).toContain(
        `(deny network-outbound (remote unix-socket (subpath "${daemonDir}")))`,
      );
    }
    expect(profile).not.toContain(".bun/bin");
    expect(profile).not.toContain(".iris/app");

    // Omitting sessionDir does not synthesize a broken topics/<id> subpath
    const noSessionProfile = await buildSeatbeltProfile(config);
    expect(noSessionProfile).not.toContain(
      path.join(config.chatsDir, "topics"),
    );
  });

  it("resolves sessionDir only from explicit slug path or home fallback and passes slug dir from bash/script tools", async () => {
    const dir = await makeTempDir();
    const config = await loadDaemonConfig({ irisHome: dir, fixtureMode: true });
    await ensureIrisDirectories(config);

    // Home falls back to chats/home when sessionDir is omitted; topic IDs never synthesize topics/<id>
    expect(resolveSeatbeltSessionDir(config, { sessionId: "home" })).toBe(
      path.join(config.chatsDir, "home"),
    );
    expect(
      resolveSeatbeltSessionDir(config, { sessionId: "topic-150e520c" }),
    ).toBeUndefined();
    const explicitSlugDir = path.join(
      config.chatsDir,
      "topics",
      "2026-12-29-stronglifts-520c",
    );
    expect(
      resolveSeatbeltSessionDir(config, {
        sessionId: "topic-150e520c",
        sessionDir: explicitSlugDir,
      }),
    ).toBe(explicitSlugDir);

    const store = new FileSqliteSessionStore(config);
    await store.initialize();
    const topic = await store.createTopic({
      title: "StrongLifts 5x5",
      modelId: config.defaultDeepModel,
      modelTier: "deep",
      ephemeral: false,
    });
    const expectedSlugDir = store.getSessionDir(topic.id);
    expect(expectedSlugDir).toContain(path.join("topics", topic.slug));
    expect(expectedSlugDir.endsWith(topic.id)).toBe(false);

    const seenOpts: ExecOptions[] = [];
    const recordingTarget: ExecutionTarget = {
      id: "recording",
      exec: vi.fn(async (_cmd, opts) => {
        seenOpts.push(opts);
        return {
          exitCode: 0,
          stdout: "ok",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        };
      }),
      execArgv: vi.fn(async (_argv, opts) => {
        seenOpts.push(opts);
        return {
          exitCode: 0,
          stdout: "ok",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        };
      }),
    };

    const ctx = {
      config,
      session: topic,
      streamId: "stream-1",
      getMessageId: () => "msg-1",
      signal: new AbortController().signal,
      store,
      target: recordingTarget,
    };

    await executeSandboxedBash(
      ctx,
      { title: "Check context", command: "ls" },
      "call-bash",
    );
    await executeSandboxedPython(
      ctx,
      { title: "Run python", code: "print(1)" },
      "call-py",
    );
    await executeSandboxedTypeScript(
      ctx,
      { title: "Run ts", code: "console.log(1)" },
      "call-ts",
    );

    expect(seenOpts).toHaveLength(3);
    for (const opts of seenOpts) {
      expect(opts.sessionId).toBe(topic.id);
      expect(opts.sessionDir).toBe(expectedSlugDir);
    }

    store.close();
  });

  it("defaults LocalJobsSeatbeltTarget cwd to <sessionDir>/scratch and exports IRIS_CHAT_DIR and IRIS_SCRATCH", async () => {
    const dir = await makeTempDir();
    const config = await loadDaemonConfig({ irisHome: dir, fixtureMode: true });
    await ensureIrisDirectories(config);
    const target = new LocalJobsSeatbeltTarget(config);

    const topicSessionDir = path.join(
      config.chatsDir,
      "topics",
      "2026-12-29-scratch-cwd-a1b2",
    );
    const expectedScratchDir = path.join(topicSessionDir, "scratch");

    const res = await target.exec(
      String.raw`printf "%s\n%s\n%s\n" "$(pwd -P)" "$IRIS_CHAT_DIR" "$IRIS_SCRATCH"`,
      {
        sessionId: "topic-a1b2",
        sessionDir: topicSessionDir,
        toolCallId: "call-scratch-env",
      },
    );
    expect(res.exitCode).toBe(0);
    const [actualCwd, actualChatDir, actualScratch] = res.stdout
      .trim()
      .split("\n");
    expect(actualCwd).toBe(await realpath(expectedScratchDir));
    expect(actualChatDir).toBe(topicSessionDir);
    expect(actualScratch).toBe(expectedScratchDir);

    // Explicit cwd override still takes precedence while env vars remain set
    const overrideRes = await target.exec(
      String.raw`printf "%s\n%s\n" "$(pwd -P)" "$IRIS_SCRATCH"`,
      {
        sessionId: "topic-a1b2",
        sessionDir: topicSessionDir,
        cwd: config.workspaceDir,
        toolCallId: "call-scratch-override",
      },
    );
    expect(overrideRes.exitCode).toBe(0);
    const [overrideCwd, overrideScratch] = overrideRes.stdout
      .trim()
      .split("\n");
    expect(overrideCwd).toBe(await realpath(config.workspaceDir));
    expect(overrideScratch).toBe(expectedScratchDir);
  });
});

describe("broker-executors containment", () => {
  it("blocks dangerous browser subcommands and out-of-workspace -o output paths", async () => {
    const workspace = await makeTempDir();
    const baseReq = {
      action: "host_cli" as const,
      sessionId: "home",
      idempotencyKey: "k1",
      tool: "browser" as const,
    };

    for (const bad of ["daemon", "setup", "upgrade", "diff", "record"]) {
      const reason = await validateHostCliRequest(
        { ...baseReq, args: [bad] },
        workspace,
      );
      expect(reason).toMatch(/not permitted/u);
    }

    expect(
      await validateHostCliRequest(
        {
          ...baseReq,
          args: [
            "fill-secret",
            "--tab",
            "t1",
            "e1",
            "--lease",
            "l1",
            "--field",
            "password",
          ],
        },
        workspace,
      ),
    ).toBeNull();

    expect(
      await validateHostCliRequest(
        {
          ...baseReq,
          args: [
            "screenshot",
            "--tab",
            "t1",
            "-o",
            path.join(workspace, "shot.png"),
          ],
        },
        workspace,
      ),
    ).toBeNull();

    expect(
      await validateHostCliRequest(
        {
          ...baseReq,
          args: ["screenshot", "--tab", "t1", "-o", "/tmp/shot.png"],
        },
        workspace,
      ),
    ).toBeNull();

    const escaped = await validateHostCliRequest(
      {
        ...baseReq,
        args: [
          "screenshot",
          "--tab",
          "t1",
          "-o",
          path.join(os.homedir(), ".zshrc"),
        ],
      },
      workspace,
    );
    expect(escaped).toMatch(/must stay inside Iris workspace or \/tmp/u);

    const escapedFlagEq = await validateHostCliRequest(
      {
        ...baseReq,
        args: [
          "screenshot",
          "--tab",
          "t1",
          `--out=${path.join(os.homedir(), ".iris", "app", "pwn")}`,
        ],
      },
      workspace,
    );
    expect(escapedFlagEq).toMatch(/must stay inside Iris workspace or \/tmp/u);
  });
});
