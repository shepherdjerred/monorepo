import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { LocalVoiceModels } from "@shepherdjerred/voice-assistant";
import { initializeLocalVoiceModelsForRuntime } from "@shepherdjerred/voice-assistant/local-models.ts";
import { rawFileToDiscordOpusPackets } from "./voice-audio-packets.ts";
import { atomicWrite } from "@shepherdjerred/streambot/voice/corpus-io.ts";
import { evaluateDiscordOpusPackets } from "@shepherdjerred/streambot/voice/corpus-evaluator.ts";
import { resolveVoiceWakePhrase } from "@shepherdjerred/streambot/voice/corpus-phrases.ts";
import { streambotVoiceLifecycleDeps } from "@shepherdjerred/streambot/voice/local-voice.ts";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "input-dir": { type: "string" },
    labels: { type: "string" },
    "assets-dir": { type: "string" },
    runtime: { type: "string", default: "native" },
    concurrency: { type: "string", default: "4" },
    "min-recall": { type: "string", default: "0.9" },
    "max-false-accept-rate": { type: "string", default: "0.002" },
    "window-offsets-ms": { type: "string" },
    report: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
  allowPositionals: false,
});

if (values.help) {
  process.stdout
    .write(`Replay labeled private wake captures through the production local wake path.

Usage:
  bun run voice:captures:evaluate --input-dir <.context/...> --assets-dir <dir>
    [--labels <file>] [--runtime native|wasm] [--concurrency <n>]
    [--min-recall 0.9] [--max-false-accept-rate 0.002] [--report <file>]
    [--window-offsets-ms <comma-separated>]

<input-dir> holds captures downloaded from the private capture bucket in their
YYYY/MM/DD/<capture-id>/ layout and must sit under a .context directory. The
labels file (default <input-dir>/labels.json) is
  { "version": 1, "clips": [{ "capture": "YYYY/MM/DD/<id>", "expected": "wake" | "no-wake" }] }
Each speaker.wav is Opus-encoded and replayed through the production decode,
keyword, and phrase-verifier path. --window-offsets-ms overrides the production
verifier window offsets for a tuning sweep. Only aggregate counts are written;
nothing in the report identifies a capture, speaker, or transcript.
`);
  process.exit(0);
}

const LabelsSchema = z.strictObject({
  version: z.literal(1),
  clips: z
    .array(
      z.strictObject({
        capture: z.string().regex(/^\d{4}\/\d{2}\/\d{2}\/[0-9a-f-]{36}$/u),
        expected: z.enum(["wake", "no-wake"]),
      }),
    )
    .min(1),
});

/** The few manifest fields this replay reads; present in every manifest schema version. */
const CaptureWakeSchema = z.object({
  kind: z.literal("wake-candidate"),
  wake: z.object({
    phrase: z.string().min(1),
    verifierAccepted: z.boolean().optional(),
  }),
});

const SCORE_BUCKETS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] as const;

type Counts = {
  clips: number;
  productionAccepted: number;
  replayCandidates: number;
  replayAccepted: number;
};

type ClipResult = {
  readonly expected: "wake" | "no-wake";
  readonly productionFragment: string;
  readonly productionAccepted: boolean;
  readonly candidate: boolean;
  readonly accepted: boolean;
  readonly score: number | null;
};

const inputDir = path.resolve(z.string().min(1).parse(values["input-dir"]));
if (!inputDir.includes(`${path.sep}.context${path.sep}`)) {
  throw new Error("Capture recordings must remain under a .context directory");
}
const phrase = resolveVoiceWakePhrase("hey-streambot");
const assetsDir = z
  .string()
  .min(1)
  .parse(
    values["assets-dir"] ??
      Bun.env["VOICE_ASSETS_DIR"] ??
      phrase.defaultAssetsDir,
  );
const runtime = z.enum(["native", "wasm"]).parse(values.runtime);
const concurrency = z.coerce
  .number()
  .int()
  .min(1)
  .max(16)
  .parse(values.concurrency);
const minRecall = z.coerce.number().min(0).max(1).parse(values["min-recall"]);
const maxFalseAcceptRate = z.coerce
  .number()
  .min(0)
  .max(1)
  .parse(values["max-false-accept-rate"]);
const labels = LabelsSchema.parse(
  await Bun.file(
    path.resolve(values.labels ?? path.join(inputDir, "labels.json")),
  ).json(),
);
const reportPath = path.resolve(
  values.report ??
    path.join(inputDir, "..", "streambot-capture-evaluation.json"),
);
const windowOffsetsMs =
  values["window-offsets-ms"] === undefined
    ? undefined
    : z
        .array(z.coerce.number().int().min(-1000).max(2000))
        .min(1)
        .parse(values["window-offsets-ms"].split(","));
const lifecycleDeps = {
  ...streambotVoiceLifecycleDeps(),
  ...(windowOffsetsMs === undefined
    ? {}
    : { verificationWindowOffsetsMs: windowOffsetsMs }),
};
const ffmpegPath = Bun.env["FFMPEG_PATH"] ?? "ffmpeg";

async function evaluateCapture(
  models: LocalVoiceModels,
  clip: z.infer<typeof LabelsSchema>["clips"][number],
): Promise<ClipResult> {
  const captureDir = path.resolve(inputDir, clip.capture);
  if (!captureDir.startsWith(`${inputDir}${path.sep}`)) {
    throw new Error("Capture path escapes its input directory");
  }
  const manifest = CaptureWakeSchema.parse(
    await Bun.file(path.join(captureDir, "manifest.json")).json(),
  );
  const packets = await rawFileToDiscordOpusPackets(
    path.join(captureDir, "speaker.wav"),
    ffmpegPath,
    "Capture conversion failed",
  );
  try {
    const result = await evaluateDiscordOpusPackets(
      models,
      packets,
      lifecycleDeps,
    );
    return {
      expected: clip.expected,
      productionFragment: manifest.wake.phrase,
      productionAccepted: manifest.wake.verifierAccepted === true,
      candidate: result.candidate,
      accepted: result.activated,
      score: result.verifierScore,
    };
  } finally {
    for (const packet of packets) packet.fill(0);
  }
}

async function evaluateAll(): Promise<ClipResult[]> {
  const results: ClipResult[] = [];
  let next = 0;
  const workers = await Promise.all(
    Array.from(
      { length: concurrency },
      async () =>
        await initializeLocalVoiceModelsForRuntime(
          phrase.assetManifest(assetsDir),
          runtime,
        ),
    ),
  );
  try {
    await Promise.all(
      workers.map(async (models) => {
        for (;;) {
          const clip = labels.clips[next];
          next += 1;
          if (clip === undefined) return;
          results.push(await evaluateCapture(models, clip));
        }
      }),
    );
  } finally {
    await Promise.all(
      workers.map(async (models) => {
        await models.close();
      }),
    );
  }
  return results;
}

function tally(results: readonly ClipResult[]): Counts {
  return {
    clips: results.length,
    productionAccepted: results.filter((result) => result.productionAccepted)
      .length,
    replayCandidates: results.filter((result) => result.candidate).length,
    replayAccepted: results.filter((result) => result.accepted).length,
  };
}

function histogram(results: readonly ClipResult[]): Record<string, number> {
  const buckets: Record<string, number> = { none: 0 };
  for (const lower of SCORE_BUCKETS) buckets[lower.toFixed(1)] = 0;
  for (const result of results) {
    if (result.score === null) {
      buckets["none"] = (buckets["none"] ?? 0) + 1;
      continue;
    }
    const lower =
      SCORE_BUCKETS.findLast((bucket) => (result.score ?? 0) >= bucket) ?? 0;
    const key = lower.toFixed(1);
    buckets[key] = (buckets[key] ?? 0) + 1;
  }
  return buckets;
}

function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

const results = await evaluateAll();
const positives = results.filter((result) => result.expected === "wake");
const negatives = results.filter((result) => result.expected === "no-wake");
const fragments = [
  ...new Set(results.map((result) => result.productionFragment)),
].toSorted();
const byFragment = Object.fromEntries(
  fragments.map((fragment) => [
    fragment,
    {
      wake: tally(
        positives.filter((result) => result.productionFragment === fragment),
      ),
      noWake: tally(
        negatives.filter((result) => result.productionFragment === fragment),
      ),
    },
  ]),
);
const positiveCounts = tally(positives);
const negativeCounts = tally(negatives);
const recall = rate(positiveCounts.replayAccepted, positiveCounts.clips);
const falseAcceptRate = rate(
  negativeCounts.replayAccepted,
  negativeCounts.clips,
);
const report = {
  version: 1,
  evaluatedAt: new Date().toISOString(),
  runtime,
  windowOffsetsMs: windowOffsetsMs ?? "production",
  thresholds: { minRecall, maxFalseAcceptRate },
  wake: {
    ...positiveCounts,
    productionRecall: rate(
      positiveCounts.productionAccepted,
      positiveCounts.clips,
    ),
    recall,
    scoreHistogram: histogram(positives),
  },
  noWake: {
    ...negativeCounts,
    productionFalseAcceptRate: rate(
      negativeCounts.productionAccepted,
      negativeCounts.clips,
    ),
    falseAcceptRate,
    scoreHistogram: histogram(negatives),
  },
  byProductionFragment: byFragment,
  passed:
    recall !== null &&
    falseAcceptRate !== null &&
    recall >= minRecall &&
    falseAcceptRate <= maxFalseAcceptRate,
};
await atomicWrite(reportPath, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(
  `${JSON.stringify(report, null, 2)}\naggregate report: ${reportPath}\n`,
);
if (!report.passed) {
  throw new Error("Real-capture wake acceptance thresholds failed");
}
