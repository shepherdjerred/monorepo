import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { expect, it, vi } from "vitest";
import type { Logger } from "@shepherdjerred/discord-plays-core/logger.ts";
import { GameplayRecordings } from "#src/media/recordings.ts";

const sessionId = "7654dfda-02ce-47a0-b374-d45f3f305714";
const logger: Logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};
const policy = { bytes: 16, ageMs: 24 * 60 * 60 * 1000, queueBytes: 8 };

async function withRecordings(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "arcade-recordings-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("retains each encoder run, signals activity, and forwards the original mux bytes", async () => {
  await withRecordings(async (root) => {
    const recorder = await GameplayRecordings.create(
      root,
      logger,
      () => Promise.resolve(true),
      policy,
    );
    const started = Promise.withResolvers<undefined>();
    const states: boolean[] = [];
    const recordings = recorder.forSession(sessionId, "brawl", (active) => {
      states.push(active);
      if (active) started.resolve(undefined);
    });
    const source = new PassThrough();
    const first = buffer(recordings.open(source));
    source.write("abc");
    await started.promise;
    source.end("def");
    const firstBytes = await first;
    expect(firstBytes.toString()).toBe("abcdef");
    const second = await buffer(
      recordings.open(Readable.from([Buffer.from("second")])),
    );
    expect(second.toString()).toBe("second");
    await recordings.close();
    const directory = await readdir(root);
    const files = directory.toSorted();
    expect(files).toHaveLength(2);
    expect(files.every((file) => /-[12]\.nut$/.test(file))).toBe(true);
    const contents = await Promise.all(
      files.map((file) => readFile(path.join(root, file), "utf8")),
    );
    expect(contents).toEqual(["abcdef", "second"]);
    expect(states).toContain(true);
    expect(states.at(-1)).toBe(false);
  });
});

it("recovers interrupted files, prunes expired files, and evicts the oldest completed recording for quota", async () => {
  await withRecordings(async (root) => {
    const expired = path.join(root, `melee-${sessionId}-1000-1.nut`);
    const interrupted = path.join(root, `brawl-${sessionId}-2000-1.recording`);
    await writeFile(expired, "expired");
    await utimes(expired, new Date(0), new Date(0));
    await writeFile(interrupted, "0123456789ab");
    const recorder = await GameplayRecordings.create(
      root,
      logger,
      () => Promise.resolve(true),
      policy,
    );
    expect(await readdir(root)).toEqual([
      `brawl-${sessionId}-2000-1.partial.nut`,
    ]);
    const recordings = recorder.forSession(sessionId, "mkwii", vi.fn());
    await buffer(recordings.open(Readable.from([Buffer.from("newest")])));
    await recordings.close();
    const files = await readdir(root);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^mkwii-/);
  });
});

it("forwards the complete mux when the disk backlog or active recording exceeds its cap", async () => {
  await withRecordings(async (root) => {
    const recorder = await GameplayRecordings.create(
      root,
      logger,
      () => Promise.resolve(true),
      {
        ...policy,
        bytes: 4,
      },
    );
    const started = Promise.withResolvers<undefined>();
    const recording = recorder.forSession(sessionId, "melee", (active) => {
      if (active) started.resolve(undefined);
    });
    const source = new PassThrough();
    const playing = buffer(recording.open(source));
    source.write("one");
    await started.promise;
    source.end("two");
    const bytes = await playing;
    expect(bytes.toString()).toBe("onetwo");
    const overQueue = await buffer(
      recording.open(Readable.from([Buffer.from("over queue")])),
    );
    expect(overQueue.toString()).toBe("over queue");
    await recording.close();
    const files = await readdir(root);
    expect(files.filter((name) => name.endsWith(".partial.nut"))).toHaveLength(
      1,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "Arcade recording incomplete",
      expect.objectContaining({ result: "backpressure" }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "Arcade recording incomplete",
      expect.objectContaining({ result: "storage_limit" }),
    );
  });
});
