import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  entriesToModelMessages,
  irisMessageToContextEntry,
} from "#src/brain/context-format.ts";
import { convertHeicToJpeg } from "#src/node/heic.ts";
import {
  inferMediaTypeFromName,
  isAllowedUserUploadType,
} from "#src/server/attachments.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempHome = useTempDirFactory("iris-heic-");
async function sendPhoto() {
  const { config, store, sessionDir } = await createFixtureStore(
    await makeTempHome(),
  );
  await mkdir(path.join(sessionDir, "attachments"), { recursive: true });
  await writeFile(path.join(sessionDir, "attachments", "a.heic"), "heic");
  const now = "2026-12-27T22:21:54.000Z";
  const entry = irisMessageToContextEntry(
    {
      id: "u1",
      localKey: "u1",
      sessionId: "home",
      parentMessageId: null,
      role: "user",
      source: "web",
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq: 1,
      parts: [
        {
          type: "file",
          partId: "f1",
          name: "photo.heic",
          mediaType: "image/heic",
          blobRef: "attachments/a.heic",
          sizeBytes: 4,
        },
      ],
    },
    sessionDir,
  );
  store.close();
  if (entry === null) throw new Error("Expected a context entry");
  const send = async () => {
    const [message] = await entriesToModelMessages([entry], config, sessionDir);
    return message?.content;
  };
  const filePath = await realpath(
    path.join(sessionDir, "attachments", "a.heic"),
  );
  return { send, irisHome: config.irisHome, filePath };
}

describe("HEIC photos", () => {
  it("accepts uploads", () => {
    expect(isAllowedUserUploadType("image/heic")).toBe(true);
    expect(inferMediaTypeFromName("IMG_0001.HEIF")).toBe("image/heif");
  });

  it("converts a photo once and sends the JPEG to the model", async () => {
    const { send, irisHome, filePath } = await sendPhoto();
    const runner = vi.fn(async (cmd: readonly string[]) => {
      await writeFile(cmd.at(-1) ?? "", "jpeg bytes");
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const first = await convertHeicToJpeg({ irisHome, filePath, runner });
    expect(await convertHeicToJpeg({ irisHome, filePath, runner })).toBe(first);
    expect(runner).toHaveBeenCalledOnce();
    expect(await send()).toContainEqual({
      type: "file",
      mediaType: "image/jpeg",
      data: new TextEncoder().encode("jpeg bytes"),
    });
  });

  it("tells the model when a photo cannot be converted", async () => {
    // The file is not a real photo, so conversion fails on every platform.
    const { send } = await sendPhoto();
    expect(JSON.stringify(await send())).toContain("could not be converted");
  });
});
