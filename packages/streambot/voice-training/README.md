# Streambot phrase-verifier training

The production classifier is trained with LiveKit's openWakeWord-compatible pipeline at commit
`95448a7559c453fcd87645bd67b247ffb45f85b0`. The checked-in
`streambot-cascade.yaml` is the canonical recipe. Its `/data` and `/output` paths are intended to
be persistent mounts on a Linux GPU worker; the formal synthetic holdout and private human
holdout must never be mounted into that worker.

On the pinned LiveKit checkout, install the training extras and run:

```bash
uv sync --all-extras
uv run livekit-wakeword setup --config /workspace/streambot-cascade.yaml
uv run livekit-wakeword run /workspace/streambot-cascade.yaml
```

The setup must include the complete ACAV100M 2,000-hour feature artifact. Do not use
`--skip-acav`. The recipe generates 40,000 training positives, 40,000 adversarial negatives,
45,000 standalone backgrounds, additional validation splits, and two noisy augmentation rounds.
Use an external GPU worker; running the full 100,000-step job is deliberately not part of normal
CI.

Select a threshold using only the generated tuning split. Then package the accepted classifier
from the monorepo:

```bash
cd packages/streambot
bun run voice:verifier:package \
  --livekit-dir ../../.context/livekit-wakeword \
  --model-dir <persistent-output>/hey_streambot_cascade \
  --threshold <reviewed-threshold>
```

Packaging fails unless the source corpus meets the minimum provenance counts and the full ACAV
artifact is present. It checksum-pins the mel, embedding, classifier, and a generated positive
smoke WAV. Voice-enabled startup then requires both native and WASM runtimes to accept that smoke
fixture. Packaging is not acceptance: the canonical corpus, untouched human holdout, Linux image,
and live Discord gates must still pass.

## Real-capture evaluation

The synthetic corpus cannot show how the cascade behaves on Discord Opus audio from real
speakers. Every wake candidate is already captured privately (see the voice diagnosis how-to), so
tuning uses those captures as a labeled holdout:

1. Download the capture prefix for the window under study into a directory under `.context/`
   (`AWS_PROFILE=seaweedfs aws s3 sync s3://streambot-voice-captures/voice-captures/<YYYY/MM> ...`).
2. Label each capture's `speaker.wav` locally — for example with an offline Whisper model — as
   `wake` (the clip contains "hey streambot") or `no-wake` (no wake phrase or fragment of it), and
   leave ambiguous clips out. Write the labels as
   `{ "version": 1, "clips": [{ "capture": "YYYY/MM/DD/<id>", "expected": "wake" }] }`.
3. Replay them through the production decode, keyword, and verifier path:

```bash
cd packages/streambot
bun run voice:captures:evaluate --input-dir ../../.context/voice-captures \
  --labels <labels.json> --assets-dir <prepared-assets> --report <report.json>
```

`--window-offsets-ms=-80,0,80` sweeps verifier window placement without a code change. The report
holds only aggregate counts and score histograms. Transcripts, labels, and audio stay in
`.context` and are deleted after the decision; never commit them or copy them into the image.

## Keyword-spotter tuning

The sherpa keyword file is stage 1: it only nominates candidates, and the phrase verifier gates
every one of them. Tune only the full-phrase entries (`HEY_STREAMBOT`, `HEY_STREAM_BOT`) in
`STREAMBOT_KEYWORD_FRAGMENTS` and regenerate the file with `voice:keywords:generate`. The bare
`HEY`, `STREAM`, `STREAMBOT`, and `BOT` fragments are already permissive; loosening them only
adds verifier load. Measure a change on the synthetic corpus (`sherpaCandidateConfusion`) and on
labeled real captures, then re-run the real-noise replay above, because every new candidate is
another chance for a verifier false accept.

## Real-capture fine-tune

`wake-verifier.json` version 2 marks a classifier fine-tuned on private real captures after the
LiveKit run above. Its `fineTune` block holds aggregate provenance only; the captures, labels,
and features never enter the repository or the image.

The fine-tune starts from the packaged classifier weights and trains briefly with an L2 pull back
toward them, on:

- positives: verifier windows around the labeled phrase end in real wake clips, plus the
  synthetic corpus `tuning` split (never its `holdout` split);
- negatives: every window of labeled real non-wake clips (ordinary speech, partial phrases, and
  the bare name) and of the corpus `tuning` negatives.

Evaluate it on speakers it never saw (group speakers so none appears in both training and
evaluation) and on a later time window, choose the threshold on those evaluation splits, and
compare against the current classifier at its current threshold. Ship it only if it is no worse
on recall and false accepts. Then run the corpus evaluation, the real-noise replay, and the image
recognition smoke. The dated report in `reports/` records the result.

`voice:verifier:package` packages LiveKit runs only and writes version 1. For a fine-tune, replace
the classifier, then update `threshold`, `assets.classifier`, and the `fineTune` counts in
`wake-verifier.json` from the report. The model loader and the image smoke check the checksums
and schema.
