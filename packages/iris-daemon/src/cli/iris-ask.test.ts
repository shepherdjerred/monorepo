import path from "node:path";
import { BrokerRequestSchema } from "@shepherdjerred/iris-protocol/approvals";
import { describe, expect, it } from "vitest";
import {
  buildDelegateAskRequest,
  IRIS_ASK_USAGE,
  parseAskArgs,
} from "#src/cli/iris-ask.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

const CLI_DIR = path.resolve(import.meta.dirname);

async function runCliHelp(scriptName: string, flag: string) {
  return spawnAndCapture(["bun", "run", path.join(CLI_DIR, scriptName), flag], {
    env: {
      ...Bun.env,
      IRIS_BROKER_SOCK: "/nonexistent/iris-broker-test.sock",
    },
    timeoutMs: 10_000,
  });
}

describe("iris-ask argument parsing and CLI --help", () => {
  it("parses -h and --help without treating them as a prompt", () => {
    expect(parseAskArgs(["--help"])).toEqual({
      help: true,
      prompt: "",
      maxSteps: 10,
      webSearch: true,
      json: false,
    });
    expect(parseAskArgs(["-h"])).toEqual({
      help: true,
      prompt: "",
      maxSteps: 10,
      webSearch: true,
      json: false,
    });
  });

  it("parses flags, prompt text, and -- literal separator", () => {
    expect(
      parseAskArgs([
        "--model",
        "gemini-2.5-flash",
        "--max-steps",
        "5",
        "--json",
        "Summarize my inbox",
      ]),
    ).toEqual({
      help: false,
      prompt: "Summarize my inbox",
      modelId: "gemini-2.5-flash",
      maxSteps: 5,
      webSearch: true,
      json: true,
    });

    expect(parseAskArgs(["--", "--help"])).toEqual({
      help: false,
      prompt: "--help",
      maxSteps: 10,
      webSearch: true,
      json: false,
    });
  });

  it("supports --max-steps up to 25, --out-file, --label, --no-web, and --flag=value syntax", () => {
    const parsed = parseAskArgs([
      "--label",
      "Primary benchmarks",
      "--out-file",
      "research/findings/benchmarks.md",
      "--max-steps",
      "25",
      "--no-web",
      "Analyze local benchmark CSVs",
    ]);
    expect(parsed).toEqual({
      help: false,
      prompt: "Analyze local benchmark CSVs",
      maxSteps: 25,
      outFile: "research/findings/benchmarks.md",
      label: "Primary benchmarks",
      webSearch: false,
      json: false,
    });

    const eqParsed = parseAskArgs([
      "--label=Specs",
      "--out-file=research/findings/specs.md",
      "--max-steps=18",
      "--model=gpt-6-luna",
      "Inspect specs",
    ]);
    expect(eqParsed).toEqual({
      help: false,
      prompt: "Inspect specs",
      modelId: "gpt-6-luna",
      maxSteps: 18,
      outFile: "research/findings/specs.md",
      label: "Specs",
      webSearch: true,
      json: false,
    });

    expect(parseAskArgs(["--max-steps", "26", "Too high"]).maxSteps).toBe(10);
    expect(parseAskArgs(["--max-steps", "0", "Too low"]).maxSteps).toBe(10);
  });

  it("builds a schema-valid delegate_ask broker request with research options", () => {
    const args = parseAskArgs([
      "--label",
      "Vendor pricing",
      "--out-file",
      "research/findings/pricing.md",
      "--max-steps",
      "18",
      "--no-web",
      "Compare pricing tiers",
    ]);
    const req = buildDelegateAskRequest({
      args,
      sessionId: "topic-123",
      toolCallId: "tc-1",
      depth: 1,
      idempotencyKey: "ask-test-1",
    });
    expect(BrokerRequestSchema.parse(req)).toEqual({
      action: "delegate_ask",
      sessionId: "topic-123",
      toolCallId: "tc-1",
      idempotencyKey: "ask-test-1",
      prompt: "Compare pricing tiers",
      maxSteps: 18,
      depth: 1,
      outFile: "research/findings/pricing.md",
      label: "Vendor pricing",
      webSearch: false,
    });
  });

  it("exits 0 with usage on stdout for iris-ask --help and -h without hitting the broker", async () => {
    for (const flag of ["--help", "-h"]) {
      const res = await runCliHelp("iris-ask.ts", flag);
      expect(res.exitCode).toBe(0);
      expect(res.stdout.trim()).toBe(IRIS_ASK_USAGE);
      expect(res.stderr).toBe("");
    }
  });

  it("exits 0 with usage on stdout for other iris-* CLIs on --help", async () => {
    for (const script of [
      "iris-cred.ts",
      "iris-heartbeat.ts",
      "iris-obsidian.ts",
      "iris-proxy.ts",
      "iris-send.ts",
      "iris-sync-apps.ts",
      "iris-vault-req.ts",
      "iris-vault-sync.ts",
      "iris-vault.ts",
    ]) {
      const res = await runCliHelp(script, "--help");
      expect(res.exitCode, `${script} --help failed: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain("Usage:");
      expect(res.stderr).toBe("");
    }
  });
});
