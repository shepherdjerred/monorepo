/**
 * Manual Hey Scout microphone probe: mic → shared audio lifecycle → one
 * OpenAI transcription request. No Discord identity is involved, so the
 * durable Explore turn is exercised by the normal app or `/scout join`; this
 * probe isolates microphone → wake → endpoint → transcription. Mirrors streambot's
 * `local-voice-probe.ts`/`voice-harness.ts` pair, trimmed to one always-on
 * loop.
 *
 * Requirements (deliberately not checked into CI):
 *  - macOS with ffmpeg on PATH (AVFoundation capture);
 *  - trained hey-scout assets in --assets-dir (see
 *    `src/voice-assistant/constants.ts` for the manifest filenames);
 *  - LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY (via `toolkit run`) or legacy
 *    VOICE_OPENAI_API_KEY in the environment.
 *
 * Usage:
 *   bun scripts/smoke/voice-probe.ts --list-devices
 *   toolkit run --env LLM_GATEWAY_URL,LLM_GATEWAY_API_KEY,LLM_GATEWAY_HOST -- \
 *     bun scripts/smoke/voice-probe.ts --device 1 --assets-dir ~/scout-voice-models
 *
 * Say "hey scout, how much true damage does Cho'Gath ult do at rank one" and
 * expect a printed transcript and verified command.
 */
import { parseArgs } from "node:util";
import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";
import {
  createNoopVoiceMetrics,
  buildAvfoundationCaptureCommand,
  DiscordOpusEncoder,
  initializeLocalVoiceModels,
  listAvfoundationAudioDevices,
  loadSpokenFeedbackClips,
  NOOP_VOICE_LOGGER,
  verifyWakeTranscript,
  VoiceAudioLifecycle,
} from "@shepherdjerred/voice-assistant";
import {
  scoutVoiceAssetManifest,
  VOICE_FEEDBACK_CLIP_FILES,
  VOICE_FRAGMENT_TAIL_MS,
  VOICE_MAX_UTTERANCE_MS,
  VOICE_PRE_ROLL_MS,
  VOICE_WAKE_PREFIXES,
} from "#src/voice-assistant/constants.ts";
import {
  transcribeVoiceQuestion,
  type VoiceAudioEndpoint,
} from "@shepherdjerred/voice-assistant/openai-audio.ts";

const help = `Hey Scout local voice probe

Usage:
  bun scripts/smoke/voice-probe.ts --list-devices
  toolkit run --env LLM_GATEWAY_URL,LLM_GATEWAY_API_KEY,LLM_GATEWAY_HOST -- \\
    bun scripts/smoke/voice-probe.ts --device <index> [--assets-dir <path>]

Options:
  --device <index>       AVFoundation audio-device index
  --assets-dir <path>    Trained hey-scout assets (default: $VOICE_ASSETS_DIR or /opt/scout/voice)
  --list-devices         List AVFoundation microphone indices
  --no-feedback-clips    Skip the feedback WAVs (pre-training runs only; a
                         complete bundle must load them or the probe fails,
                         exactly like production's fatal bootstrap)
  -h, --help             Show this help

Ctrl-C quits.`;

const LIST_DEVICES_OPTION = { type: "boolean", default: false } as const;
const HELP_OPTION = { type: "boolean", short: "h", default: false } as const;

type VoiceProbeCredential = VoiceAudioEndpoint & { readonly apiKey: string };

export function resolveVoiceProbeCredential(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): VoiceProbeCredential {
  const credentials = providerCredentialsFromEnv(env, {
    caller: "scout-voice-probe",
  });
  if (credentials.gateway !== undefined) {
    const headers: Record<string, string> = {};
    if (credentials.gateway.caller !== undefined) {
      headers["X-LLM-Caller"] = credentials.gateway.caller;
    }
    if (credentials.gateway.host !== undefined) {
      headers["X-LLM-Host"] = credentials.gateway.host;
    }
    return {
      apiKey: credentials.gateway.apiKey,
      baseUrl: `${credentials.gateway.url}/openai`,
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
    };
  }
  const directKey =
    env["VOICE_OPENAI_API_KEY"]?.trim() || credentials.openai?.apiKey;
  if (directKey !== undefined && directKey.length > 0) {
    return { apiKey: directKey };
  }
  throw new Error(
    "Set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY (or VOICE_OPENAI_API_KEY) for voice transcription",
  );
}

async function listDevices(): Promise<void> {
  const devices = await listAvfoundationAudioDevices("ffmpeg");
  for (const device of devices) {
    console.log(`[${String(device.index)}] ${device.name}`);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      // This intentionally permits an incomplete pre-training bundle.
      "no-feedback-clips": { type: "boolean", default: false },
      device: { type: "string" },
      "assets-dir": { type: "string" },
      "list-devices": LIST_DEVICES_OPTION,
      help: HELP_OPTION,
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log(help);
    return;
  }
  if (process.platform !== "darwin") {
    throw new Error("The microphone probe uses AVFoundation and is macOS-only");
  }
  if (values["list-devices"]) {
    await listDevices();
    return;
  }
  const deviceText = values.device;
  if (deviceText === undefined) {
    throw new Error("Pass --device <index>; find one with --list-devices");
  }
  const deviceIndex = Number(deviceText);
  if (!Number.isInteger(deviceIndex) || deviceIndex < 0) {
    throw new Error("--device must be a non-negative AVFoundation index");
  }
  const credential = resolveVoiceProbeCredential(Bun.env);
  const assetsDir =
    values["assets-dir"] ?? Bun.env["VOICE_ASSETS_DIR"] ?? "/opt/scout/voice";

  console.log(`Loading hey-scout models from ${assetsDir} ...`);
  const models = await initializeLocalVoiceModels(
    scoutVoiceAssetManifest(assetsDir),
    "auto",
    NOOP_VOICE_LOGGER,
  );
  // The probe is the trained-asset acceptance tool, so a missing or
  // malformed feedback WAV fails it exactly like production's fatal
  // bootstrap would — a passing probe must mean a bootable bundle. Skipping
  // is an explicit pre-training opt-out, never a silent downgrade.
  if (values["no-feedback-clips"]) {
    console.log(
      "(--no-feedback-clips: rejected/bare wakes stay silent; this bundle is NOT production-complete)",
    );
  } else {
    await loadSpokenFeedbackClips(assetsDir, VOICE_FEEDBACK_CLIP_FILES);
  }

  const noop = createNoopVoiceMetrics();
  const encoder = new DiscordOpusEncoder();
  const lifecycle = new VoiceAudioLifecycle({
    models,
    preRollMs: VOICE_PRE_ROLL_MS,
    maxUtteranceMs: VOICE_MAX_UTTERANCE_MS,
    fragmentTailMs: VOICE_FRAGMENT_TAIL_MS,
    metrics: noop.lifecycle,
    observability: { logger: NOOP_VOICE_LOGGER, stagePrefix: "scout.voice" },
    onCandidate: (candidate) => {
      console.log(`sherpa candidate: ${candidate.phrase}`);
    },
    onLocalVerification: (evidence) => {
      console.log(
        `local verifier: ${evidence.accepted ? "ACCEPTED" : "rejected"} (score ${evidence.score.toFixed(3)})`,
      );
    },
    onTurn: async (turn) => {
      try {
        const transcript = await transcribeVoiceQuestion({
          ...credential,
          pcm16k: turn.pcm16k,
          signal: new AbortController().signal,
        });
        const verified = verifyWakeTranscript(transcript, VOICE_WAKE_PREFIXES);
        console.log(`transcript: ${JSON.stringify(transcript)}`);
        console.log(`wake verified: ${verified === null ? "N" : "Y"}`);
        console.log(`command: ${JSON.stringify(verified?.command ?? "")}`);
      } catch (error) {
        console.error("transcription failed:", error);
      } finally {
        turn.pcm16k.fill(0);
      }
    },
  });

  console.log(
    `Capturing from device ${deviceText}. Say "hey scout, ..." (Ctrl-C quits)`,
  );
  const subprocess = Bun.spawn(
    buildAvfoundationCaptureCommand("ffmpeg", deviceIndex),
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  process.on("SIGINT", () => {
    subprocess.kill("SIGTERM");
    lifecycle.close();
    void (async () => {
      await models.close();
      process.exit(0);
    })();
  });
  for await (const chunk of subprocess.stdout) {
    for (const opus of encoder.encode(chunk)) {
      lifecycle.accept({ userId: "local-probe", opus });
    }
    chunk.fill(0);
  }
  const exitCode = await subprocess.exited;
  if (exitCode !== 0) {
    const stderrText = await new Response(subprocess.stderr).text();
    throw new Error(
      `ffmpeg exited with ${String(exitCode)}: ${stderrText.trim()}`,
    );
  }
}

if (import.meta.main) await main();
