---
title: Streambot voice assistant
description: Why Streambot combines local wake gates, bounded OpenAI turns, correlated telemetry, and short-lived private diagnostic audio.
---

Streambot listens while a playback session exists or after `/stream join`. The cheap, continuous
part stays local: each pooled streamer account uses permissive sherpa fragments to nominate a
speaker, then a phrase-specific LiveKit/openWakeWord-compatible ONNX model verifies **Hey
Streambot** over the rolling audio. It opens no OpenAI connection until both local layers pass.

The pipeline mechanics are shared, not streambot-specific: they live in
[`packages/voice-assistant`](https://github.com/shepherdjerred/monorepo/tree/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/voice-assistant)
(`@shepherdjerred/voice-assistant`), with the per-session state machine in
[`audio-lifecycle.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/voice-assistant/src/audio-lifecycle.ts)
and the cloud turn in
[`realtime-turn.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/voice-assistant/src/realtime-turn.ts).
Discord transports, prom-client metrics, logging, OTel span prefixes, the wake phrase, and the
playback tools are all injected
[ports](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/voice-assistant/src/ports.ts),
so streambot's series and trace names survived the extraction byte-identical. Streambot's own
bindings and composition stay in `packages/streambot/src/voice/`: the hey-streambot constants and
asset manifest
([`constants.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/streambot/src/voice/constants.ts)),
the model-loading and lifecycle-port bindings
([`local-voice.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/streambot/src/voice/local-voice.ts)),
the production Realtime turn binding
([`realtime-voice.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/streambot/src/voice/realtime-voice.ts)),
the playback tools
([`voice-tools.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/streambot/src/voice/voice-tools.ts)),
and the session composition root
([`voice-assistant-session.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/streambot/src/voice/voice-assistant-session.ts)),
with the metric adapters in
[`voice-metrics-ports.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/streambot/src/observability/voice-metrics-ports.ts).

```mermaid
flowchart LR
  accTitle: Streambot hybrid voice command lifecycle
  accDescr: Identified Discord voice passes through local wake verification and endpointing, then routes closed intents through gpt-6-luna Decisions before falling back to a bounded gpt-realtime-2.1 turn.

  D[Discord normal voice<br/>identified Opus] --> L[Local decode and<br/>per-speaker pre-roll]
  L --> K{Permissive sherpa<br/>phrase or fragment?}
  K -->|no| L
  K -->|candidate| S[Hold this speaker's audio<br/>until the fragment tail elapses]
  S --> W{Phrase-specific<br/>local ONNX verifier}
  W -->|reject| L
  W -->|pass| V[Silero VAD from candidate<br/>ends command]
  V --> O[Commit audio to<br/>gpt-transcribe]
  O --> C{Hey Streambot near<br/>the start of the transcript?}
  C -->|reject| L
  C -->|pass| X[Delete audio item;<br/>classify via gpt-6-luna /v1/decisions]
  X -->|closed intent >= 0.80| P[One typed, permission-checked<br/>playback tool]
  X -->|non_command >= 0.80| L
  X -->|open args / < 0.80 / refusal| T[Add verified command text;<br/>request one gpt-realtime-2.1 response]
  T --> P
  P -->|Realtime turn| R[Short spoken reply<br/>over normal voice]
  P -->|Decisions fast path| L
  R --> L
  P -->|needs a choice| F[Arm same-speaker follow-up<br/>15 s, at most twice]
  F --> V
  G[Separate Go Live<br/>movie audio and video] -. duck to 20% .-> R
```

Once the transcript gate strips **Hey Streambot** and deletes the raw audio item, `voice-command-router.ts` classifies the normalized command with `gpt-6-luna` on OpenAI's `/v1/decisions` endpoint before requesting Realtime speech. Closed parameterless and fixed-enum controls (`pause`, `resume`, `skip`, `previous`, `restart`, `stop`, `clear`, `shuffle`, `subtitles_off`, loop modes, and numbered channel switches) update playback and the player card immediately, so synthesizing a spoken confirmation only adds latency, audio-token cost, and movie ducking. High-confidence `non_command` classifications close silently instead of babbling over accidental wakes. Requests with open arguments, status questions that need a spoken answer, refusals, and classifications below `0.80` confidence fall through to `gpt-realtime-2.1`. Fast-pathed intents invoke the same `VoiceMutationGate` and permission-checked tool wrapper in [`voice-tools.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/streambot/src/voice/voice-tools.ts) as Realtime tool calls.

Candidates are per speaker. Bare fragments such as **hey** fire hundreds of times a day, so a
pending candidate holds only its own speaker's audio while every other speaker keeps their own
keyword stream; a rejection resets only that speaker. Only a verified wake takes the floor: it
supersedes other speakers' unverified candidates and holds the room until its single assistant
turn is delivered.

Endpointing cannot be purely packet-driven: Discord clients negotiate DTX and stop sending RTP at
the end of speech, so while a candidate is pending the lifecycle runs a wall-clock ticker and,
after a missing-packet gap, feeds synthetic silence through the same path real trailing silence
would take. A broken ticker degrades to the bounded max-utterance timeout, never to extra cloud
calls.

Exact variables, asset paths, and limits are in
[Streambot voice configuration](/reference/streambot-voice/).

## Trust boundaries

The design assumption is that the model is untrusted input, not an authority. Every boundary below
exists so that a compromised or merely confused model cannot exceed what the speaker could already
do with a slash command.

- Discord's SSRC mapping supplies the user identity; the model can never choose a user ID. Tools
  bind the detected speaker in
  [`voice-tools.ts`](https://github.com/shepherdjerred/monorepo/blob/6b8aa36e58656850415e2a040160ad96937e4a67/packages/streambot/src/voice/voice-tools.ts).
- `auto` ranks scoped history, fuzzy local matches, and YouTube together. Character-performance
  requests also search an AI-cover spelling. `local`, `history`, and `youtube` remain strict source
  choices. Voice tools reject URLs and expose no general-purpose web capability; the source rules live in
  [`playback-command-service.ts`](https://github.com/shepherdjerred/monorepo/blob/6b8aa36e58656850415e2a040160ad96937e4a67/packages/streambot/src/commands/playback-command-service.ts).
- Anyone may request media. Skip and seek retain requester-or-admin checks; stop remains admin-only.
  Voice reuses the same
  [permission predicates](https://github.com/shepherdjerred/monorepo/blob/6b8aa36e58656850415e2a040160ad96937e4a67/packages/streambot/src/discord/permissions.ts)
  as the slash commands rather than defining its own.
- The transcript gate runs only after the local verifier accepted the audio, so it checks that the
  utterance is addressed to Streambot rather than re-verifying the acoustics. It accepts the greeting
  within the first three words and a name within three edits of "streambot", because transcription
  turns the invented name into "streamer" or "streamboat" on real wakes.
- One wake permits at most one mutating tool, enforced by `VoiceMutationGate`. Ambiguity produces a
  short retry request and no change. Only the same speaker may answer without another wake phrase,
  for 15 seconds and at most twice.
- The utterance ends locally and both it and the whole cloud transaction are capped. Cloud
  verification is rate-limited per playback session by the shared package's
  [`cloud-verification-rate-limiter.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/voice-assistant/src/cloud-verification-rate-limiter.ts),
  with a cooldown after a rejected transcript. Working PCM and verifier features are erased after
  accepted, rejected, interrupted, and timed-out trials; the exact bounded diagnostic clip is
  separately queued for private, time-limited storage.

## Audio paths and privacy

The normal Discord voice connection is opt-in bidirectional for Streambot: incoming DAVE audio is
decrypted before the session receives it, and assistant Opus goes back through that same connection.
The movie continues on the independent Go Live connection. During a reply Streambot applies a
ducking multiplier, then restores the newest desired playback volume—even when volume changed while
it was speaking or the Realtime call failed. That restore-on-every-path behavior is the whole
reason ducking is a multiplier over the desired volume rather than a saved-and-replayed value; see
[`assistant-audio-output.ts`](https://github.com/shepherdjerred/monorepo/blob/6b8aa36e58656850415e2a040160ad96937e4a67/packages/streambot/src/streamer/assistant-audio-output.ts).

Model assets are pinned into the image and checksum-verified at build time by
[the Dockerfile's `voice-models` stage](https://github.com/shepherdjerred/monorepo/blob/6b8aa36e58656850415e2a040160ad96937e4a67/packages/streambot/Dockerfile).
Voice-enabled startup fails if the dedicated OpenAI key, KWS model, phrase-verifier
manifest/checksums, ONNX runtime, or Silero VAD model is invalid — the shared package's
[`local-models.ts`](https://github.com/shepherdjerred/monorepo/blob/35c991ecd1665794e0f684f40de05b4ee69b78d4/packages/voice-assistant/src/local-models.ts)
(loading the manifest streambot builds in `constants.ts`) treats every one of those as fatal
rather than degrading to a weaker gate.

Each locally verified candidate is transcribed with no prompt naming Streambot. A
local false accept therefore transmits the ~2 s pre-roll plus the utterance to the transcription
endpoint before the transcript gate rejects it and the turn closes. Queue and now-playing tool
results sent to OpenAI are requester-anonymous: no Discord user IDs leave the process. A
rejected prefix closes silently before `response.create`; an accepted prefix replaces the committed
audio item with command-only text. OpenAI SDK tracing is disabled. Streambot instead creates one
controlled trace rooted at each wake candidate, with child spans for verification, endpointing,
OpenAI, tools, and reply delivery. Private OTLP logs and traces may contain Discord IDs,
transcripts, normalized commands, and validated tool inputs/results so an operator can reconstruct
the turn. They never contain credentials or raw audio. Metrics remain bounded: counters and
histograms have finite labels, while guild and channel IDs appear only on active-session gauges
that disappear at teardown. The OpenAI project should use zero-data retention when that control is
available.

Diagnostic audio has a different boundary from telemetry. Every wake candidate stores the exact
16 kHz mono verifier window when rejected, or the full endpointed utterance when accepted. This is
the audio the detector actually evaluated, after Discord Opus decode and resampling. An admin can
also open a short, process-wide debug window to capture each speaker separately when a wake is
missed before candidate detection. These private objects expire after 90 days and are not backed up.
Audio uploads first; a versioned `manifest.json` uploads last, so a manifest is the commit marker for
a complete capture. Storage or OTLP outages reduce evidence but never delay or fail a voice command.

Media memory has a narrower boundary than telemetry. SQLite stores structured request intent,
canonical source metadata, requester and guild scope, request state, and playback starts. It never stores
transcripts, audio, credentials, or expiring direct media URLs. User-global history supports
continuity across servers, while guild history keeps shared-room requests discoverable.

## Launch posture

Production ships with `VOICE_ASSISTANT_ENABLED=true`; the flag is the single GitOps rollback knob
and there is no guild allowlist. The bar for shipping is correctness and boundedness, not wake-word
perfection, because the failure modes are asymmetric:

- A **missed wake** costs a repeat of "Hey Streambot". Recall on real recordings is imperfect
  (the packaged sherpa matcher recognized 8/11 cafe-noise recordings in the last live diagnostic).
- A **local false accept** costs one rate-limited transcription of ~2 s of pre-roll plus the
  utterance, which the strict transcript gate then rejects — never an action, never a spoken reply
  from the Realtime model. Per session that is bounded to a burst of two and five per minute, under
  the budget on Streambot's `llm-gateway` virtual key. Every OpenAI call — the Realtime turn,
  transcription, speech, and Decisions — goes through the gateway, which holds the provider key.
- A **wrong action** requires the transcript to begin with the normalized wake phrase and the
  model to pick a permission-checked tool — the same authority the speaker already has via slash.

What must pass before merge is the deterministic suite (the full turn against a fake Realtime
transport, the lifecycle including DTX endpointing, corpus integrity) and the image's two-runtime
recognition smoke. Wake quality is **measured, not gated**: the operator-run corpus evaluation
([`corpus-evaluator.ts`](https://github.com/shepherdjerred/monorepo/blob/6b8aa36e58656850415e2a040160ad96937e4a67/packages/streambot/src/voice/corpus-evaluator.ts))
writes date-stamped reports to `packages/streambot/voice-training/reports/`, and the live
two-account e2e matrix plus the three-speaker human holdout remain available as diagnostics.
After a deploy, the dedicated Streambot Voice dashboard separates transport readiness, ingress,
activation, quality, cloud/tool activity, output/ducking, and capture health. A trace ID drills into
Tempo and correlated Loki records; a capture ID finds the private manifest and WAV. Five quiet
minutes produce one diagnostic info log and the next packet produces a recovery log. Silence alone
does not notify because an empty voice channel is normal. The emergency rollback is the kill switch
back to `false`.

The full phrase-verifier recipe and operator procedure live in
[`packages/streambot/voice-training/`](https://github.com/shepherdjerred/monorepo/tree/6b8aa36e58656850415e2a040160ad96937e4a67/packages/streambot/voice-training).
Packaging requires the minimum training counts, the complete ACAV100M general-speech artifact, and
a generated positive smoke WAV. Both local runtimes must accept that checksum-pinned smoke sample;
successfully loading an ONNX graph is insufficient.

The corpus, keywords, packaging, and evaluation tooling stays in streambot but serves every
trained wake phrase: each phrase is a self-contained
[profile](https://github.com/shepherdjerred/monorepo/blob/8cf8056934b7fa7d9238f5d43ae88c63afeacd8e/packages/streambot/src/voice/corpus-phrases.ts),
and the [hey-streambot defaults](https://github.com/shepherdjerred/monorepo/blob/8cf8056934b7fa7d9238f5d43ae88c63afeacd8e/packages/streambot/src/voice/corpus-recipes.ts)
are unchanged. Scout's "hey scout" verifier trains through the same tools; its recipe and operator
procedure live in
[`packages/scout-for-lol/packages/backend/voice-training/`](https://github.com/shepherdjerred/monorepo/tree/8cf8056934b7fa7d9238f5d43ae88c63afeacd8e/packages/scout-for-lol/packages/backend/voice-training).

The production image requires both sherpa runtimes and the in-process phrase-verifier graph to
complete inference as the deployment user; merely opening model files is not a successful smoke.
Corpus evaluation is deliberately not a build step: it is a multi-hour acceptance measurement an
operator runs inside the built image, with the report committed to
`packages/streambot/voice-training/reports/`. None of the 400 corpus clips ship at runtime. The
emergency rollback is the same global kill switch set back to `false`.

## Related

- [Run the Streambot voice probe](/how-to/run-the-streambot-voice-probe/) — exercise the cascade from a macOS console
- [Diagnose Streambot voice](/how-to/diagnose-streambot-voice/) — capture a missed wake and follow metrics, traces, logs, and WAVs
- [Streambot voice configuration](/reference/streambot-voice/) — variables, model assets, and fixed limits
