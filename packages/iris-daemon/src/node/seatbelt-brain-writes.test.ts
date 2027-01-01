import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  executeSandboxedPython,
  executeSandboxedTypeScript,
} from "#src/brain/bash-tool.ts";
import { buildSeatbeltProfile } from "#src/node/sandbox/seatbelt-profile.ts";
import type {
  ExecOptions,
  ExecutionTarget,
} from "#src/node/seatbelt-target.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const createTempHome = useTempDirFactory("iris-seatbelt-brain-test-");

describe("buildSeatbeltProfile brain & skill write allowlist", () => {
  test("allows direct writes to all Brain docs and local skills for interactive chats", async () => {
    const irisHome = await createTempHome();
    const { config, store } = await createFixtureStore(irisHome);
    const profile = await buildSeatbeltProfile(config, {
      proxyPort: 43_210,
      allowBrainWrites: true,
    });
    for (const doc of [
      "MEMORY.md",
      "SOUL.md",
      "HEARTBEAT.md",
      "PROACTIVE_PREFERENCES.md",
    ]) {
      expect(profile).toContain(path.join(irisHome, doc));
    }
    expect(profile).toContain(
      `(allow file-write* (subpath "${path.join(irisHome, "skills")}"))`,
    );
    expect(profile).not.toContain(path.join(irisHome, "app", "skills"));
    store.close();
  });

  test("denies Brain doc and local skill writes when allowBrainWrites is false", async () => {
    const irisHome = await createTempHome();
    const { config, store } = await createFixtureStore(irisHome);
    const profile = await buildSeatbeltProfile(config, {
      proxyPort: 43_210,
      allowBrainWrites: false,
    });
    for (const doc of [
      "MEMORY.md",
      "SOUL.md",
      "HEARTBEAT.md",
      "PROACTIVE_PREFERENCES.md",
    ]) {
      expect(profile).not.toContain(path.join(irisHome, doc));
    }
    expect(profile).not.toContain(path.join(irisHome, "skills"));
    store.close();
  });

  test("forwards allowBrainWrites to execArgv for python and typescript tools", async () => {
    const irisHome = await createTempHome();
    const { config, store } = await createFixtureStore(irisHome);
    const ephemeral = await store.createTopic({
      title: "Ephemeral",
      modelId: config.defaultDeepModel,
      modelTier: "deep",
      ephemeral: true,
    });
    const normal = await store.createTopic({
      title: "Normal",
      modelId: config.defaultDeepModel,
      modelTier: "deep",
      ephemeral: false,
    });
    const seen: (boolean | undefined)[] = [];
    const target: ExecutionTarget = {
      id: "spy",
      tmpDir: irisHome,
      exec: () =>
        Promise.resolve({
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        }),
      execArgv: (_argv, options: ExecOptions) => {
        seen.push(options.allowBrainWrites);
        return Promise.resolve({
          exitCode: 0,
          stdout: "ok",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        });
      },
    };
    const makeCtx = (session: typeof ephemeral) => ({
      config,
      session,
      streamId: "stream-1",
      getMessageId: () => "msg-1",
      signal: new AbortController().signal,
      store,
      target,
    });

    await executeSandboxedPython(
      makeCtx(ephemeral),
      { title: "py ephemeral", code: "print(1)" },
      "c1",
    );
    await executeSandboxedTypeScript(
      makeCtx(ephemeral),
      { title: "ts ephemeral", code: "1" },
      "c2",
    );
    await executeSandboxedPython(
      makeCtx(normal),
      { title: "py normal", code: "print(1)" },
      "c3",
    );
    await executeSandboxedTypeScript(
      makeCtx(normal),
      { title: "ts normal", code: "1" },
      "c4",
    );

    expect(seen).toEqual([false, false, true, true]);
    store.close();
  });
});
