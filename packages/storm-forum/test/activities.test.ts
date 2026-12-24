import { describe, expect, it, vi } from "vitest";
import type * as ActivityModule from "@temporalio/activity";
import type * as ConfigModule from "#src/config.ts";
import type * as ProcessModule from "#src/process.ts";

const mocks = vi.hoisted(() => ({
  status: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  importErrors: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  php: vi.fn(
    async (
      _args: readonly string[],
      _cwd?: string,
      _timeoutMs?: number,
      _stdin?: string,
    ) => "",
  ),
}));
vi.mock("#src/minecraft.ts", () => ({ updateMinecraftStatus: mocks.status }));
vi.mock("#src/error-import.ts", () => ({
  importForumErrors: mocks.importErrors,
}));
vi.mock("#src/process.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessModule>()),
  runPhp: mocks.php,
}));
vi.mock("@temporalio/activity", async (importOriginal) => ({
  ...(await importOriginal<typeof ActivityModule>()),
  heartbeat: vi.fn(),
}));
vi.mock("#src/config.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof ConfigModule>()),
  createForumConfig: () => ({
    value: async (key: string) => (key === "season" ? "auto" : true),
  }),
  forumFlagOptions: () => ({}),
}));
vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: () => ({}),
}));
import { ApplicationFailure } from "@temporalio/activity";
import { InvalidForumAnnouncementError } from "#src/process.ts";
import {
  announceCommand,
  createMaintainStormForum,
  importStormForumErrors,
  publishForumAnnouncement,
} from "#src/activities.ts";

describe("independent housekeeping outcomes", () => {
  it("reports sanitized import failure independently of housekeeping", async () => {
    mocks.php.mockClear();
    mocks.status.mockClear();
    mocks.importErrors.mockRejectedValueOnce(
      new Error("sensitive database detail"),
    );
    await expect(importStormForumErrors("prod")).rejects.toThrow(
      "Forum error import failed; will retry",
    );
    await expect(importStormForumErrors("prod")).resolves.toBeUndefined();
    expect(mocks.php).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it.each([
    [
      "old only",
      undefined,
      "http://old@errors.invalid/2",
      "http://old@errors.invalid/2",
    ],
    [
      "new only",
      "http://new@errors.invalid/1",
      undefined,
      "http://new@errors.invalid/1",
    ],
    [
      "both",
      "http://new@errors.invalid/1",
      "http://old@errors.invalid/2",
      "http://new@errors.invalid/1",
    ],
    ["neither", undefined, undefined, undefined],
  ])("imports with the %s DSN", async (_name, newValue, oldValue, dsn) => {
    vi.stubEnv("ERRORS_DSN", newValue);
    vi.stubEnv("BUGSINK_DSN", oldValue);
    try {
      await importStormForumErrors("prod");
      expect(mocks.importErrors).toHaveBeenLastCalledWith({
        stage: "prod",
        dsn,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("refreshes status even when forum policy fails, while retaining the failure", async () => {
    mocks.status.mockClear();
    mocks.php.mockRejectedValueOnce(new Error("policy failure"));
    await expect(createMaintainStormForum("prod")()).rejects.toThrow(
      "Forum housekeeping failed",
    );
    expect(mocks.status).toHaveBeenCalledOnce();
  });
  it("still runs forum maintenance if writing the status cache fails", async () => {
    mocks.php.mockClear();
    mocks.status.mockRejectedValueOnce(new Error("cache write failure"));
    await expect(createMaintainStormForum("prod")()).rejects.toThrow(
      "Forum housekeeping failed",
    );
    expect(mocks.php).toHaveBeenCalledTimes(2);
  });
});

const announcement = {
  key: "vigil-2026",
  title: "Winter Vigil begins",
  message: "Light the [B]Vigil[/B] together.\nDoors open daily.",
  node: "news",
  authorId: 1,
};

describe("forum announcement command", () => {
  it("publishes with a JSON receipt and keeps the body on stdin, out of argv", () => {
    const { args, stdin } = announceCommand(announcement);
    expect(args).toEqual(["cmd.php", "storm:announce", "--publish", "--json"]);
    expect(args.join(" ")).not.toContain("Vigil");
    expect(JSON.parse(stdin)).toEqual(announcement);
  });
  it.each([
    ["an unmanaged node", { node: "missing" }],
    ["a category node", { node: "official" }],
    ["a non-slug key", { key: "Winter Vigil" }],
    ["a blank title", { title: "  " }],
    ["a blank message", { message: "\n" }],
    ["a fractional author", { authorId: 1.5 }],
    ["an unknown field", { pinned: true }],
  ])("rejects %s without retrying", (_case, override) => {
    let failure: unknown;
    try {
      announceCommand({ ...announcement, ...override });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ApplicationFailure);
    expect(failure).toMatchObject({
      nonRetryable: true,
      type: "InvalidForumAnnouncement",
    });
  });
});

describe("publishForumAnnouncement", () => {
  it("marks native validation rejections non-retryable", async () => {
    mocks.php.mockRejectedValueOnce(new InvalidForumAnnouncementError());
    await expect(publishForumAnnouncement(announcement)).rejects.toMatchObject({
      nonRetryable: true,
      type: "InvalidForumAnnouncement",
    });
  });
  it("keeps native infrastructure failures retryable", async () => {
    const failure = new Error("Publication lock is held");
    mocks.php.mockRejectedValueOnce(failure);
    await expect(publishForumAnnouncement(announcement)).rejects.toBe(failure);
  });
  it("returns the created or existing thread receipt", async () => {
    const receipt = {
      status: "existing",
      threadId: 42,
      url: "https://forum.ts-mc.net/threads/winter-vigil-begins.42/",
    };
    mocks.php.mockClear();
    mocks.php.mockResolvedValueOnce(`${JSON.stringify(receipt)}\n`);
    await expect(publishForumAnnouncement(announcement)).resolves.toEqual(
      receipt,
    );
    const [args, cwd, timeoutMs, stdin] = mocks.php.mock.calls[0] ?? [];
    expect([args, cwd, timeoutMs]).toEqual([
      ["cmd.php", "storm:announce", "--publish", "--json"],
      "/app/forum",
      30_000,
    ]);
    expect(JSON.parse(stdin ?? "")).toEqual(announcement);
  });
  it("fails loudly when the command does not return a publication receipt", async () => {
    mocks.php.mockResolvedValueOnce(
      '{"status":"preview","threadId":null,"url":null}\n',
    );
    await expect(publishForumAnnouncement(announcement)).rejects.toThrow();
  });
});
