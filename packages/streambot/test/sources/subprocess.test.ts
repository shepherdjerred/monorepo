import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runSubprocess } from "@shepherdjerred/streambot/sources/subprocess.ts";
import { runSubtitleProcess } from "@shepherdjerred/streambot/sources/subtitle-process.ts";
import { createFakeCli } from "#fake-cli";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("cross-platform fake CLI spawning", () => {
  test("runSubprocess and runSubtitleProcess spawn fake CLIs cleanly with cmd metacharacters and spaces", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "streambot fake cli "));
    tempDirs.push(dir);
    const cli = await createFakeCli(
      dir,
      "yt-dlp-probe",
      [
        "for (const arg of Bun.argv.slice(2)) {",
        String.raw`  await Bun.write(Bun.stdout, arg + "\n");`,
        "}",
      ].join("\n"),
    );

    const args = [
      "-o",
      "out.%(ext)s",
      "--print",
      "%(playlist_title)s\t%(url)s\t%(title)s",
      "a&b (test)",
    ];
    const lines: string[] = [];
    const subResult = await runSubprocess(
      [cli, ...args],
      AbortSignal.timeout(10_000),
      (line) => {
        lines.push(line);
      },
    );
    expect(subResult.exitCode).toBe(0);
    expect(lines).toEqual(args);

    const subtitleResult = await runSubtitleProcess(
      [cli, ...args],
      AbortSignal.timeout(10_000),
    );
    expect(subtitleResult.ok).toBe(true);
    expect(subtitleResult.stdout.trimEnd().split("\n")).toEqual(args);
  });

  test("runSubtitleProcess degrades cleanly on missing executables and non-zero exits", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "streambot-fail-cli-"));
    tempDirs.push(dir);
    const failing = await createFakeCli(
      dir,
      "failing-tool",
      'console.error("boom"); process.exit(2);',
    );

    const failed = await runSubtitleProcess(
      [failing],
      AbortSignal.timeout(10_000),
    );
    expect(failed.ok).toBe(false);
    expect(failed.stderr).toContain("boom");

    const missing = await runSubtitleProcess(
      [path.join(dir, process.platform === "win32" ? "nope.cmd" : "nope")],
      AbortSignal.timeout(10_000),
    );
    expect(missing.ok).toBe(false);
  });
});
