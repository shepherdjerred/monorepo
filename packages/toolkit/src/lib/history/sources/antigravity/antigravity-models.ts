// Antigravity model-id and legacy-name lookups, transcribed from ccusage's
// Rust adapter (`rust/adapters/antigravity/src/parser.rs`). Antigravity's
// protobuf schema sometimes carries only a numeric model id, or a legacy/
// placeholder text name — both need mapping to the real model id used
// elsewhere (e.g. in the shared `@shepherdjerred/llm-models` pricing
// catalog).

export function modelNameFromId(id: number): string {
  switch (id) {
    case 246:
      return "gemini-2.5-pro";
    case 312:
      return "gemini-2.5-flash";
    case 313:
    case 329:
      return "gemini-2.5-flash-thinking";
    case 330:
      return "gemini-2.5-flash-lite";
    case 281:
    case 282:
      return "claude-4-sonnet";
    case 290:
    case 291:
      return "claude-4-opus";
    case 333:
    case 334:
      return "claude-4.5-sonnet";
    case 340:
    case 341:
      return "claude-4.5-haiku";
    case 342:
      return "model_openai_gpt_oss_120b_medium";
    default:
      return id >= 1000
        ? `model_placeholder_m${String(id - 1000)}`
        : `antigravity-model-${String(id)}`;
  }
}

const MODEL_NAME_MAP: Readonly<Record<string, string>> = {
  "gemini 3.8 flash": "gemini-3.8-flash",
  "gemini-3.8-flash-n": "gemini-3.8-flash",
  model_placeholder_m318: "gemini-3.8-flash",
  model_placeholder_m319: "gemini-3.8-flash",
  model_placeholder_m320: "gemini-3.8-flash",
  "gemini 3.7 flash": "gemini-3.7-flash",
  "gemini 3.7 flash thinking": "gemini-3.7-flash",
  "gemini 3.7 pro": "gemini-3.7-pro",
  "gemini 3.7 pro thinking": "gemini-3.7-pro",
  "gemini 3.6 flash": "gemini-3.6-flash",
  "gemini 3 flash": "gemini-3.6-flash",
  "gemini 3.6 pro": "gemini-3.6-pro",
  "gemini 3 pro": "gemini-3-pro",
  "gemini 3 pro thinking": "gemini-3-pro",
  "gemini 2.5 flash": "gemini-2.5-flash",
  "gemini 2.5 pro": "gemini-2.5-pro",
  "gemini 2.0 flash": "gemini-2.0-flash",
  "gemini 2 flash": "gemini-2.0-flash",
  "gemini 2.0 pro": "gemini-2.0-pro",
  "gemini 1.5 flash": "gemini-1.5-flash",
  "gemini 1.5 pro": "gemini-1.5-pro",
  model_placeholder_m26: "claude-opus-4-6",
  model_placeholder_m35: "claude-sonnet-4-6",
  model_placeholder_m36: "gemini-3.1-pro",
  model_placeholder_m37: "gemini-3.1-pro",
  model_placeholder_m16: "gemini-3.1-pro",
  model_placeholder_m18: "gemini-3-flash-preview",
  model_placeholder_m84: "gemini-3-flash-preview",
  model_placeholder_m47: "gemini-3-flash-preview",
  model_placeholder_m132: "gemini-3.5-flash-high",
  model_placeholder_m133: "gemini-3.5-flash-high",
  model_placeholder_m187: "gemini-3.5-flash-extra-low",
  model_placeholder_m20: "gemini-3.5-flash-medium",
  // IDs verified against the record's own name (field 19 / field 21) in
  // ccusage #2070 and local databases: 1298 is gemini-3.7-flash, 1401/1402
  // are claude-opus-5-5, 1404 is claude-sonnet-5-5, 1427/1437 are
  // gemini-4-carbon, 1525 is gemini-4-hydrogen, and 1532/1533 are
  // gemini-4-neon at High/Medium effort (effort does not change pricing).
  model_placeholder_m298: "gemini-3.7-flash",
  model_placeholder_m401: "claude-opus-5-5",
  model_placeholder_m402: "claude-opus-5-5",
  model_placeholder_m404: "claude-sonnet-5-5",
  model_placeholder_m427: "gemini-4-carbon",
  model_placeholder_m437: "gemini-4-carbon",
  model_placeholder_m525: "gemini-4-hydrogen",
  model_placeholder_m532: "gemini-4-neon",
  model_placeholder_m533: "gemini-4-neon",
  "gemini-4-carbon-low": "gemini-4-carbon",
  "gemini-4-carbon-medium": "gemini-4-carbon",
  "gemini-4-carbon-high": "gemini-4-carbon",
  "gemini-4-neon-low": "gemini-4-neon",
  "gemini-4-neon-medium": "gemini-4-neon",
  "gemini-4-neon-high": "gemini-4-neon",
  "gemini-4-hydrogen-low": "gemini-4-hydrogen",
  "gemini-4-hydrogen-medium": "gemini-4-hydrogen",
  "gemini-4-hydrogen-high": "gemini-4-hydrogen",
  "claude-opus-5-5-low": "claude-opus-5-5",
  "claude-opus-5-5-medium": "claude-opus-5-5",
  "claude-opus-5-5-high": "claude-opus-5-5",
  "claude-sonnet-5-5-low": "claude-sonnet-5-5",
  "claude-sonnet-5-5-medium": "claude-sonnet-5-5",
  "claude-sonnet-5-5-high": "claude-sonnet-5-5",
  model_openai_gpt_oss_120b_medium: "gpt-oss-120b-medium",
  "gemini-pro-default": "gemini-3.1-pro",
  "gemini-pro-agent": "gemini-3.1-pro",
  "gemini-3-flash-agent": "gemini-3.5-flash-high",
  "gemini-3-flash-agent-a": "gemini-3.5-flash-high",
  "gemini-3-flash-agent-b": "gemini-3.5-flash-high",
  "gemini-3-flash-a": "gemini-3.5-flash-high",
  "gemini-3-flash-b": "gemini-3.5-flash-high",
  "gemini-3-flash-c": "gemini-3-flash-preview",
  "gemini-3-flash": "gemini-3-flash-preview",
  "gemini-3.5-flash-low": "gemini-3.5-flash-medium",
  "gemini-3.1-pro-high": "gemini-3.1-pro",
  "gemini-3.1-pro-low": "gemini-3.1-pro",
  "gemini-3-pro-high": "gemini-3-pro",
  "gemini-3-pro-low": "gemini-3-pro",
  "claude 3.7 sonnet": "claude-3-7-sonnet",
  "claude 3.7 sonnet thinking": "claude-3-7-sonnet",
  "claude 3.5 sonnet": "claude-3-5-sonnet",
  "claude 3.5 haiku": "claude-3-5-haiku",
  "claude 3 opus": "claude-3-opus",
};

export function normalizeModelName(raw: string): string {
  const cut = raw.trim().toLowerCase();
  const truncated = cut.includes("(")
    ? cut.slice(0, cut.indexOf("(")).trim()
    : cut;
  const mapped = MODEL_NAME_MAP[truncated];
  if (mapped !== undefined) {
    return mapped;
  }
  const dashed = truncated.replaceAll(" ", "-");
  return dashed.startsWith("gemini-") ||
    dashed.startsWith("claude-") ||
    dashed.startsWith("gpt-")
    ? dashed
    : raw;
}
