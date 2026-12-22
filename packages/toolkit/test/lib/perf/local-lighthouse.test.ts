import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { describe, expect, test } from "vitest";
import {
  detectChromePath,
  evaluateMinScores,
  parseMinScores,
  resolveLighthouseCli,
  runLocalLighthouse,
} from "#lib/perf/local-lighthouse.ts";

describe("local Lighthouse runner", () => {
  test("detectChromePath prefers CHROME_PATH and falls back to OS locations", async () => {
    const withEnv = await detectChromePath(
      { CHROME_PATH: "/custom/chrome" },
      (p) => p === "/custom/chrome",
    );
    expect(withEnv).toBe("/custom/chrome");

    const macFallback = await detectChromePath(
      {},
      (p) =>
        p === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    );
    expect(macFallback).toBe(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    );

    const linuxFallback = await detectChromePath(
      {},
      (p) => p === "/usr/bin/chromium-browser",
    );
    expect(linuxFallback).toBe("/usr/bin/chromium-browser");

    const noneFound = await detectChromePath({}, () => false);
    expect(noneFound).toBeNull();
  });

  test("resolveLighthouseCli locates toolkit node_modules entrypoint", async () => {
    const expected = nodePath.join(
      "/repo",
      "packages",
      "toolkit",
      "node_modules",
      "lighthouse",
      "cli",
      "index.js",
    );
    const cli = await resolveLighthouseCli("/repo", (p) => p === expected);
    expect(cli).toBe(expected);

    await expect(resolveLighthouseCli("/repo", () => false)).rejects.toThrow(
      /Lighthouse CLI not found/,
    );
  });

  test("parseMinScores and evaluateMinScores validate thresholds", () => {
    const thresholds = parseMinScores("performance=90,seo=95");
    expect(thresholds).toEqual({ performance: 90, seo: 95 });

    expect(evaluateMinScores({ performance: 92, seo: 96 }, thresholds)).toEqual(
      { passed: true, failures: [] },
    );

    expect(evaluateMinScores({ performance: 85, seo: 98 }, thresholds)).toEqual(
      {
        passed: false,
        failures: [{ category: "performance", actual: 85, required: 90 }],
      },
    );

    expect(() => parseMinScores("unknown=90")).toThrow(/Unknown --min-score/);
    expect(() => parseMinScores("performance=150")).toThrow(/0 and 100/);
  });

  test("spawns Lighthouse CLI with expected args, copies HTML report, and cleans temp dir", async () => {
    const outDir = await mkdtemp(nodePath.join(tmpdir(), "lh-test-out-"));
    const htmlOutPath = nodePath.join(outDir, "nested", "report.html");
    let capturedCommand: string[] = [];
    let capturedEnv: Record<string, string | undefined> = {};
    let createdTmpBase = "";

    try {
      const result = await runLocalLighthouse({
        url: "http://127.0.0.1:4321/",
        preset: "desktop",
        categories: ["performance", "seo"],
        htmlOutPath,
        chromePath: "/fake/chrome",
        lighthouseCliPath: "/fake/lighthouse/cli/index.js",
        spawnImpl: async (command, { env }) => {
          capturedCommand = command;
          capturedEnv = env;
          const outArg = command.find((arg) =>
            arg.startsWith("--output-path="),
          );
          createdTmpBase = outArg?.slice("--output-path=".length) ?? "";
          await writeFile(
            `${createdTmpBase}.report.json`,
            JSON.stringify({
              requestedUrl: "http://127.0.0.1:4321/",
              finalUrl: "http://127.0.0.1:4321/",
              categories: {
                performance: { score: 0.91 },
                seo: { score: 1 },
              },
              audits: {
                "largest-contentful-paint": {
                  title: "LCP",
                  numericValue: 1200,
                  displayValue: "1.2 s",
                  score: 0.99,
                },
              },
            }),
          );
          await writeFile(
            `${createdTmpBase}.report.html`,
            "<html><body>Lighthouse HTML</body></html>",
          );
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });

      expect(capturedCommand).toContain("/fake/lighthouse/cli/index.js");
      expect(capturedCommand).toContain("--output=json");
      expect(capturedCommand).toContain("--output=html");
      expect(capturedCommand).toContain("--preset=desktop");
      expect(capturedCommand).toContain("--only-categories=performance,seo");
      expect(capturedCommand).toContain("--quiet");
      expect(capturedEnv["CHROME_PATH"]).toBe("/fake/chrome");

      expect(result.scores).toEqual({ performance: 91, seo: 100 });
      expect(result.metrics.lcp?.numericValue).toBe(1200);
      expect(result.htmlOutPath).toBe(htmlOutPath);
      expect(await readFile(htmlOutPath, "utf8")).toContain("Lighthouse HTML");
      expect(await Bun.file(`${createdTmpBase}.report.json`).exists()).toBe(
        false,
      );
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
