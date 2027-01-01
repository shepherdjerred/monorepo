import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  rules: {
    "no-console": "off",
  },
  overrides: [
    {
      files: [
        "src/*.ts",
        "src/config/**/*.ts",
        "src/discord/**/*.ts",
        "src/metadata/**/*.ts",
        "src/music/**/*.ts",
        "src/observability/**/*.ts",
        "src/pool/**/*.ts",
        "src/session/**/*.ts",
        "src/sources/**/*.ts",
        "src/sports/**/*.ts",
        "src/state/**/*.ts",
        "src/station/**/*.ts",
        "src/streamer/**/*.ts",
        "src/util/**/*.ts",
        "src/voice/**/*.ts",
        "src/web/server/**/*.ts",
      ],
      rules: { "custom-rules/prefer-structured-logging": "error" },
    },
    {
      // Single-writer rule for the userbot's outbound voice track.
      //
      // `WebRtcConnWrapper.sendAudioFrame` is one packetizer, one SSRC and one RTP timestamp
      // sequence. Two writers on it do not mix — they interleave two Opus streams into noise — and
      // the failure is silent, because both writers succeed. `StreamerLike.openAssistantAudio` makes
      // a second writer hard to reach; this makes it impossible to land one without noticing.
      //
      // This is a lint rule rather than an `architecture.config.ts` boundary because
      // `@shepherdjerred/architecture` is dependency-cruiser-based and reasons about *imports*: it
      // can say "layer A may not depend on layer B", not "this identifier may only be referenced
      // here". Its fixture harness also refuses any file under `architecture-fixtures/` that does not
      // match a declared boundary's prefix, so the negative fixture could not live there either.
      files: ["src/**/*.ts"],
      excludeFiles: ["src/streamer/voice-audio-mixer.ts"],
      rules: {
        "custom-rules/no-restricted-syntax": [
          "error",
          {
            selector:
              "CallExpression[callee.object.name='Bun'][callee.property.name=/^spawn(Sync)?$/]:not(:has(Property[key.name='env']))",
            message:
              "Pass `env` (usually Bun.env). Without it Bun hands the child the environment this process started with, including the LLM gateway keys that take-workload-keys removed.",
          },
          {
            // Calling it, or passing it along (dot or bracket notation).
            selector:
              "MemberExpression[property.name='sendAudioFrame'], MemberExpression[computed=true][property.value='sendAudioFrame']",
            message:
              "Only voice-audio-mixer.ts may send audio frames — a second writer on the voice connection's single RTP timestamp interleaves two Opus streams into garbage. Route audio through the mixer's ports.",
          },
          {
            // Declaring the surface, which is how a second writer starts: an object satisfying
            // `AudioFrameSink` handed to something other than the mixer.
            selector: "Property[key.name='sendAudioFrame']",
            message:
              "Only voice-audio-mixer.ts may implement an audio frame sink — anything else handed to `playStream`'s audioSink becomes a second writer on the voice connection. Route audio through the mixer's ports.",
          },
          {
            selector: "MethodDefinition[key.name='sendAudioFrame']",
            message:
              "Only voice-audio-mixer.ts may implement an audio frame sink — anything else handed to `playStream`'s audioSink becomes a second writer on the voice connection. Route audio through the mixer's ports.",
          },
        ],
      },
    },
  ],
});
