import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  extractZipBuffer,
  installExtensionsFromManifest,
  loadExtensionManifest,
} from "#engine/extensions.ts";

/** Builds a minimal valid ZIP buffer in memory for deterministic unit testing. */
function makeTestZip(entries: readonly (readonly [string, string])[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const rawBuf = Buffer.from(content, "utf8");
    const compressed = deflateRawSync(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04_03_4b_50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02_01_4b_50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);

    localChunks.push(local, nameBuf, compressed);
    centralChunks.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06_05_4b_50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

describe("extensions manifest and pure-TS ZIP installer", () => {
  it("loads the repository extensions.json cleanly", async () => {
    const manifestPath = path.resolve(
      import.meta.dirname,
      "..",
      "extensions.json",
    );
    const manifest = await loadExtensionManifest(manifestPath);
    expect(manifest.extensions.map((e) => e.id)).toEqual([
      "ublock-origin-lite",
      "anticaptcha",
    ]);
  });

  it("extracts zips, verifies sha256, and patches uBOL + AntiCaptcha", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-ext-test-"));
    try {
      const ubolZip = makeTestZip([
        [
          "manifest.json",
          JSON.stringify({
            declarative_net_request: {
              rule_resources: [{ id: "annoyances-cookies", enabled: false }],
            },
          }),
        ],
        [
          "rulesets/ruleset-details.json",
          JSON.stringify([{ id: "annoyances-cookies", enabled: false }]),
        ],
        [
          "js/mode-manager.js",
          `export const defaultFilteringModes = {\n    none: [],\n    basic: [],\n    optimal: [ 'all-urls' ],\n    complete: [],\n};`,
        ],
      ]);
      const acZip = makeTestZip([
        ["anticaptcha-plugin/manifest.json", JSON.stringify({ name: "ac" })],
        [
          "anticaptcha-plugin/js/config_ac_api_key.js",
          "var antiCapthaPredefinedApiKey = '';",
        ],
      ]);

      const ubolSha = createHash("sha256").update(ubolZip).digest("hex");
      const acSha = createHash("sha256").update(acZip).digest("hex");

      const fakeFetch = (url: string) =>
        Promise.resolve(
          new Response(new Uint8Array(url.includes("ubol") ? ubolZip : acZip), {
            status: 200,
          }),
        );

      const statuses = await installExtensionsFromManifest({
        extensionsRoot: tmp,
        manifest: {
          extensions: [
            {
              id: "ublock-origin-lite",
              version: "1.0.0",
              url: "https://example.com/ubol.zip",
              sha256: ubolSha,
              manifestSubdir: ".",
              patch: "ubol-cookie-notices-complete",
            },
            {
              id: "anticaptcha",
              version: "1.0.0",
              url: "https://example.com/ac.zip",
              sha256: acSha,
              manifestSubdir: "anticaptcha-plugin",
              patch: "anticaptcha-api-key",
            },
          ],
        },
        antiCaptchaApiKey: "test-secret-key",
        fetchImpl: fakeFetch,
      });

      expect(statuses.every((s) => s.installed)).toBe(true);
      const modeJs = await readFile(
        path.join(tmp, "ublock-origin-lite", "js", "mode-manager.js"),
        "utf8",
      );
      expect(modeJs).toContain("complete: [ 'all-urls' ]");
      const acConfig = await readFile(
        path.join(
          tmp,
          "anticaptcha",
          "anticaptcha-plugin",
          "js",
          "config_ac_api_key.js",
        ),
        "utf8",
      );
      expect(acConfig).toContain(
        "antiCapthaPredefinedApiKey = 'test-secret-key';",
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("rejects path traversal entries in ZIP archives", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-zip-slip-"));
    try {
      const evilZip = makeTestZip([["../escape.txt", "pwned"]]);
      await expect(extractZipBuffer(evilZip, tmp)).rejects.toThrow(
        /Unsafe ZIP entry path/u,
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
