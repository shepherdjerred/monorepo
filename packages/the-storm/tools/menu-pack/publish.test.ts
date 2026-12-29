import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyPack } from "./publish.ts";

const bytes = new TextEncoder().encode("example pack");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const key = `the-storm/packs/sha256/${sha256}.zip`;
const headers = { "Content-Type": "application/zip" };
const manifest = {
  id: "f039f586-d573-321e-80db-f1d92e4f1e2a",
  sha1: createHash("sha1").update(bytes).digest("hex"),
  sha256,
  canvasVersion: "a".repeat(40),
  url: `https://public.sjer.red/${key}`,
};

describe("menu pack delivery", () => {
  it("stores before public verification so a missing ZIP cannot prime a cached 404", async () => {
    const read = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(bytes, { headers }));
    const write = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    await expect(verifyPack(manifest, bytes, read, write)).resolves.toBe(
      manifest.url,
    );
    expect(write).toHaveBeenCalledExactlyOnceWith(key, bytes);
    expect(write).toHaveBeenCalledBefore(read);
    expect(read.mock.calls).toEqual([[manifest.url]]);
  });

  it("refuses stale or invalid responses on public verification", async () => {
    const read = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(new Response(bytes, { headers }))
      .mockResolvedValueOnce(new Response("EXAMPLE PACK", { headers }))
      .mockResolvedValueOnce(new Response(bytes))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(verifyPack(manifest, bytes, read)).resolves.toBe(manifest.url);
    await expect(verifyPack(manifest, bytes, read)).rejects.toThrow(
      "different bytes",
    );
    await expect(verifyPack(manifest, bytes, read)).rejects.toThrow(
      "application/zip",
    );
    await expect(verifyPack(manifest, bytes, read)).rejects.toThrow("HTTP 503");
  });

  it("leaves an origin collision intact without trying another write", async () => {
    const write = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("collision"));
    const read = vi.fn<() => Promise<Response>>();
    await expect(verifyPack(manifest, bytes, read, write)).rejects.toThrow(
      "collision",
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it("fails if missing in verify mode or still missing after a write", async () => {
    const read = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValue(new Response(null, { status: 404 }));
    const write = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    await expect(verifyPack(manifest, bytes, read)).rejects.toThrow("HTTP 404");
    await expect(verifyPack(manifest, bytes, read, write)).rejects.toThrow(
      "HTTP 404",
    );
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("refuses a mismatched local ZIP or descriptor before network access", async () => {
    const read = vi.fn<() => Promise<Response>>();
    for (const invalid of [
      null,
      {},
      { ...manifest, sha1: "bad" },
      { ...manifest, url: "bad" },
      { ...manifest, canvasVersion: "bad" },
    ]) {
      await expect(verifyPack(invalid, bytes, read)).rejects.toThrow(
        "disagree",
      );
    }
    await expect(verifyPack(manifest, new Uint8Array(), read)).rejects.toThrow(
      "disagree",
    );
    expect(read).not.toHaveBeenCalled();
  });
});
