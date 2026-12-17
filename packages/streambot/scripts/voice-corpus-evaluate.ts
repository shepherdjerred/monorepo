import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { atomicWrite } from "@shepherdjerred/streambot/voice/corpus-io.ts";
import { evaluateVoiceCorpus } from "@shepherdjerred/streambot/voice/corpus-evaluator.ts";
import { resolveVoiceWakePhrase } from "@shepherdjerred/streambot/voice/corpus-phrases.ts";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    phrase: { type: "string" },
    "assets-dir": { type: "string" },
    report: { type: "string" },
    "skip-soak": { type: "boolean", default: false },
    upload: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
  allowPositionals: false,
});

if (values.help) {
  process.stdout
    .write(`Evaluate a wake-phrase corpus against prepared model assets.

Usage:
  bun run voice:corpus:evaluate [--phrase hey-streambot|hey-scout]
    [--assets-dir <dir>] [--report <file>] [--skip-soak] [--upload]

The assets directory must hold the pinned base model plus the phrase's packaged wake-verifier
assets. Acceptance runs include the 2-hour negative soak; --skip-soak is for iteration only and
records the soak as skipped (which fails the pass gate).
`);
  process.exit(0);
}

const phrase = resolveVoiceWakePhrase(values.phrase);
const assetsDir = z
  .string()
  .min(1)
  .parse(
    values["assets-dir"] ??
      Bun.env["VOICE_ASSETS_DIR"] ??
      phrase.defaultAssetsDir,
  );
const reportPath = path.resolve(
  values.report ?? phrase.defaultCorpusReportPath,
);
const evalStartedAt = Date.now();
const report = await evaluateVoiceCorpus({
  assetsDir,
  phrase,
  runSoak: !values["skip-soak"],
});
await atomicWrite(reportPath, `${JSON.stringify(report, null, 2)}\n`);
if (values.upload || (Bun.env["TEST_ENGINE_INGEST_URL"]?.trim() ?? "") !== "") {
  const minRecall = Math.min(
    report.native.cleanPositiveRecall,
    report.wasm.cleanPositiveRecall,
  );
  const repoRoot = path.resolve(import.meta.dir, "../../..");
  const evalPayload = {
    suite: "streambot-voice-corpus",
    workspace: "@shepherdjerred/streambot",
    cadence: "manual",
    target: phrase.slug,
    status: report.passed ? "passed" : "failed",
    primaryMetricName: "clean_positive_recall",
    primaryMetricValue: minRecall,
    primaryMetricUnit: "ratio",
    primaryThreshold: 0.95,
    durationMs: Math.max(0, Date.now() - evalStartedAt),
    startedAt: report.evaluatedAt,
    metrics: [
      {
        name: "native.clean_positive_recall",
        value: report.native.cleanPositiveRecall,
        unit: "ratio",
        threshold: 0.95,
        comparator: "gte",
        passed: report.native.cleanPositiveRecall >= 0.95,
      },
      {
        name: "wasm.clean_positive_recall",
        value: report.wasm.cleanPositiveRecall,
        unit: "ratio",
        threshold: 0.95,
        comparator: "gte",
        passed: report.wasm.cleanPositiveRecall >= 0.95,
      },
      {
        name: "native.negative_activations",
        value: report.native.negativeActivations,
        unit: "count",
        threshold: 0,
        comparator: "lte",
        passed: report.native.negativeActivations === 0,
      },
      {
        name: "wasm.negative_activations",
        value: report.wasm.negativeActivations,
        unit: "count",
        threshold: 0,
        comparator: "lte",
        passed: report.wasm.negativeActivations === 0,
      },
      {
        name: "runtime_disagreements",
        value: report.runtimeDisagreements.length,
        unit: "count",
        passed: report.runtimeDisagreements.length === 0,
      },
    ],
    cases: [
      {
        caseName: "runtime:native",
        status:
          report.native.negativeActivations === 0 &&
          report.native.cleanPositiveRecall >= 0.95
            ? "passed"
            : "failed",
        score: report.native.cleanPositiveRecall,
        durationMs: 0,
        detail: `neg=${report.native.negativeActivations.toString()} violations=${report.native.endpointViolations.length.toString()}`,
      },
      {
        caseName: "runtime:wasm",
        status:
          report.wasm.negativeActivations === 0 &&
          report.wasm.cleanPositiveRecall >= 0.95
            ? "passed"
            : "failed",
        score: report.wasm.cleanPositiveRecall,
        durationMs: 0,
        detail: `neg=${report.wasm.negativeActivations.toString()} violations=${report.wasm.endpointViolations.length.toString()}`,
      },
    ],
  };
  await Bun.spawn(
    [
      process.execPath,
      "--no-install",
      path.join(repoRoot, "scripts", "ci", "test-engine", "upload.ts"),
      "--eval",
      "-",
      "--raw-artifact",
      reportPath,
      "--root",
      repoRoot,
    ],
    {
      stdin: new Blob([JSON.stringify(evalPayload)]),
      stdout: "ignore",
      stderr: "inherit",
      windowsHide: true,
    },
  ).exited.catch(() => null);
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (!report.passed)
  throw new Error("Voice corpus acceptance thresholds failed");
