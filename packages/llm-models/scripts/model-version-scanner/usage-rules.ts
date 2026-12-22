import { z } from "zod";

export const catalogPath = "packages/llm-models/src/catalog.json";
export const pinPath = ".model-version-scanner.json";
export const codexDefaultPath =
  "packages/dotfiles/private_dot_codex/private_config.toml";

export type Upgrade = { to: string; canEdit: boolean; reason: string };
export type Pin = {
  path: string;
  id: string;
  reason: string;
  expiresAt: string;
};
export type Finding = {
  kind: string;
  model: string;
  replacement?: string;
  reason: string;
  path: string;
  line: number;
};
export type Edit = { path: string; before: string; after: string };
export type Replacement = { offset: number; old: string; next: string };

export type ScanContext = {
  date: string;
  catalog: ReadonlySet<string>;
  known: ReadonlySet<string>;
  upgrades: Readonly<Record<string, Upgrade>>;
  pins: ReadonlyMap<string, Pin>;
  patterns: ReturnType<typeof modelPatterns>;
  builtInDefaultProvider: boolean;
};

const PinFileSchema = z.object({
  pins: z.array(
    z.object({
      path: z.string(),
      id: z.string().regex(/^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*$/iu),
      reason: z.string().refine((value) => value.trim() !== ""),
      expiresAt: z.string(),
    }),
  ),
});

const RecordSchema = z.record(z.string(), z.unknown());

export const modelContext =
  /(?:\b(?:model(?:[-_ ]?(?:id|name|ids))?|[\w.-]+[_-]model(?:[_-](?:id|name|ids))?)['"]?\s*(?::\s*[\w.[\]<>|]+(?:\s+[\w.[\]<>|]+)*\s*=|[:=])\s*(?:\[\s*)?|\b(?:languageModel|imageModel|embeddingModel|openai|anthropic|google)\s*\(\s*|--model(?:\s+|=)|['"]--model['"]\s*,\s*)['"`]?(?:(?:openai|anthropic|google|models)\/)?$/iu;

export const cliModelContext =
  /(?:--model(?:\s+|=)|['"]--model['"]\s*,\s*)['"`]?$/iu;

function isDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    !Number.isNaN(date.valueOf()) &&
    date.toISOString().slice(0, 10) === value
  );
}

export function parsePins(
  content: string,
  files: ReadonlySet<string>,
): Map<string, Pin> {
  const raw: unknown = JSON.parse(content);
  const parsed = PinFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Each ${pinPath} pin needs an exact tracked path, model ID, non-empty reason and UTC expiry (YYYY-MM-DD)`,
    );
  }
  const pins = new Map<string, Pin>();
  for (const entry of parsed.data.pins) {
    if (
      !files.has(entry.path) ||
      entry.path === pinPath ||
      entry.path === catalogPath ||
      !isDate(entry.expiresAt)
    ) {
      throw new Error(
        `Each ${pinPath} pin needs an exact tracked path, model ID, non-empty reason and UTC expiry (YYYY-MM-DD)`,
      );
    }
    const key = `${entry.path}\0${entry.id}`;
    if (pins.has(key)) {
      throw new Error(`Duplicate model pin for ${entry.path}: ${entry.id}`);
    }
    pins.set(key, entry);
  }
  return pins;
}

export function historical(filePath: string): boolean {
  return (
    /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|\.(?:tests?|specs?)\./iu.test(
      filePath,
    ) ||
    /(?:^|[/._-])(?:fixtures?|testdata|snapshots?|generated|archive|migrations?|recordings?|stories)(?:[/._-]|$)/iu.test(
      filePath,
    ) ||
    /\.(?:mdx?|rst|snap|lock)$/iu.test(filePath) ||
    /(?:^|\/)(?:bun\.lockb?|package-lock\.json|uv\.lock|Cargo\.lock)$/u.test(
      filePath,
    ) ||
    filePath ===
      "packages/toolkit/src/lib/history/sources/antigravity/antigravity-models.ts" ||
    filePath.startsWith("packages/llm-models/scripts/")
  );
}

export function modelPatterns(ids: Iterable<string>): {
  family: RegExp;
  search: RegExp;
  candidates: RegExp;
} {
  const prefixes = [
    "gpt-",
    "claude-",
    "gemini-",
    "grok-",
    "kimi-",
    "muse-",
    "text-embedding-",
    "dall-e-",
    "whisper-",
    "tts-",
    "computer-use-preview-",
    "omni-moderation-",
    "chatgpt-",
    "codex-",
    "sora-",
    "llama-",
    "o[134](?![a-z])",
  ];
  const knownPrefixes = prefixes.join("|");
  const family = new RegExp(`^(?:${knownPrefixes})`, "iu");
  const extraIds = [...ids]
    .filter((id) => !family.test(id))
    .map((id) => id.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`));
  const familyModel = `(?:${knownPrefixes})[a-z0-9-]*(?:\\.[a-z0-9-]+)*`;
  const models = [familyModel, ...extraIds].join("|");
  return {
    family,
    search: new RegExp([...prefixes, ...extraIds].join("|"), "iu"),
    candidates: new RegExp(
      `(?<![a-z0-9_-])(?:${models})(?![a-z0-9_-]|\\.[a-z0-9]|\\.?\\$\\{)`,
      "giu",
    ),
  };
}

function cliAliasUpgrade(
  model: string,
  before: string,
  upgrades: Readonly<Record<string, Upgrade>>,
): Upgrade | undefined {
  const base = /^(gpt-.+)-(?:minimal|low|medium|high|xhigh)$/u.exec(model)?.[1];
  if (
    base === undefined ||
    !Object.hasOwn(upgrades, base) ||
    !cliModelContext.test(before)
  ) {
    return undefined;
  }
  return upgrades[base];
}

export function isComment(line: string): boolean {
  return /^\s*(?:\/\/|\/\*|\*|#|<!--)/u.test(line);
}

export function builtInCodexSettings(
  content: string | undefined,
): Record<string, unknown> | undefined {
  if (content === undefined) return undefined;
  let parsedToml: unknown;
  try {
    parsedToml = Bun.TOML.parse(content);
  } catch {
    return undefined;
  }
  const parsed = RecordSchema.safeParse(parsedToml);
  if (!parsed.success) return undefined;
  const config = parsed.data;
  const unknownRouting = [
    "openai_base_url",
    "chatgpt_base_url",
    "model_catalog_json",
    "profile",
    "profiles",
  ];
  const providers = config["model_providers"];
  const ambiguousProviderTable =
    providers !== undefined &&
    (typeof providers !== "object" ||
      providers === null ||
      Array.isArray(providers) ||
      Object.hasOwn(providers, "openai"));
  if (
    ambiguousProviderTable ||
    (config["model_provider"] !== undefined &&
      config["model_provider"] !== "openai") ||
    unknownRouting.some((key) => Object.hasOwn(config, key))
  ) {
    return undefined;
  }
  return config;
}

export function codexModelOffset(
  filePath: string,
  content: string,
  builtInDefaultProvider: boolean,
): number | undefined {
  if (
    !/^packages\/dotfiles\/private_dot_codex\/(?:private_config\.toml|agents\/[^/]+\.toml)$/u.test(
      filePath,
    )
  ) {
    return undefined;
  }
  if (filePath !== codexDefaultPath && !builtInDefaultProvider) {
    return undefined;
  }
  const config = builtInCodexSettings(content);
  if (typeof config?.["model"] !== "string") return undefined;

  const lines = content.split("\n");
  const modelAssignments: number[] = [];
  let offset = 0;
  for (const line of lines) {
    if (/^\s*\[/u.test(line)) break;
    if (/'''|"""|=\s*[[{]\s*(?:#.*)?$/u.test(line)) break;
    const match =
      /^\s*model\s*=\s*(["'])([a-z0-9.-]+)\1[^\S\r\n]*(?:#[^\r\n]*)?\r?$/diu.exec(
        line,
      );
    const value = match?.indices?.[2];
    if (value !== undefined && match?.[2] === config["model"]) {
      modelAssignments.push(offset + value[0]);
    }
    offset += line.length + 1;
  }
  return modelAssignments.length === 1 ? modelAssignments[0] : undefined;
}

export function locations(content: string) {
  let line = 1;
  let start = 0;
  let end = content.indexOf("\n");
  return (offset: number) => {
    while (end !== -1 && end < offset) {
      line += 1;
      start = end + 1;
      end = content.indexOf("\n", start);
    }
    return {
      line,
      lineStart: start,
      text: content.slice(start, end === -1 ? undefined : end),
    };
  };
}

export function dynamicModelUses(filePath: string, content: string): Finding[] {
  if (!/\.[cm]?[jt]sx?$/u.test(filePath)) return [];
  const call =
    /(?:\.\s*(?:languageModel|imageModel|embeddingModel)|(?<![\w$.])(?:openai|anthropic|google))\s*\(\s*([^\s'"`,):]+|`[^`]*\$\{[^`]*`)/gu;
  const locate = locations(content);
  const findings: Finding[] = [];
  for (const match of content.matchAll(call)) {
    const { line, lineStart, text } = locate(match.index);
    const argument = match[1] ?? "";
    if (
      isComment(text) ||
      /\bfunction\s*$/u.test(text.slice(0, match.index - lineStart))
    ) {
      continue;
    }
    if (!/^[a-z_$`]/iu.test(argument)) continue;
    if (/^\w+$/u.test(argument)) {
      const declaration = new RegExp(
        `\\bconst\\s+${argument}\\s*(?::[^=;\\n]+)?=\\s*['"]`,
        "u",
      );
      if (declaration.test(content)) continue;
    }
    findings.push({
      kind: "unresolved-usage",
      model: "dynamic",
      reason:
        "The model passed to the runtime is resolved dynamically; verify its configuration or caller.",
      path: filePath,
      line,
    });
  }
  return findings;
}

export function classifyFinding(input: {
  ctx: ScanContext;
  filePath: string;
  line: number;
  model: string;
  matchIndex: number;
  before: string;
  historicalReference: boolean;
  editableOffset: number | undefined;
}): { finding: Finding; replacement?: Replacement } | undefined {
  const { ctx, filePath, line, model, matchIndex, before } = input;
  const upgrade = Object.hasOwn(ctx.upgrades, model)
    ? ctx.upgrades[model]
    : undefined;
  const alias =
    upgrade === undefined && !ctx.catalog.has(model)
      ? cliAliasUpgrade(model, before, ctx.upgrades)
      : undefined;
  const pin = ctx.pins.get(`${filePath}\0${model}`);
  const base = {
    path: filePath,
    line,
    model,
    ...(upgrade === undefined ? {} : { replacement: upgrade.to }),
  };

  if (input.historicalReference) {
    return {
      finding: {
        ...base,
        kind: "historical",
        reason:
          "Reference in docs, comments, fixtures, generated data or historical files.",
      },
    };
  }
  if (pin !== undefined && pin.expiresAt > ctx.date) {
    return {
      finding: {
        ...base,
        kind: "pinned",
        reason: `Pinned until ${pin.expiresAt}: ${pin.reason}`,
      },
    };
  }
  if (alias !== undefined) {
    return {
      finding: {
        ...base,
        kind: "review-usage",
        replacement: alias.to,
        reason:
          "The CLI model ID encodes reasoning effort. Verify the harness-specific alias for the successor.",
      },
    };
  }
  if (!ctx.catalog.has(model)) {
    return {
      finding: {
        ...base,
        kind: "uncataloged-id",
        reason:
          "Model ID is absent from the shared catalog; verify its route and metadata.",
      },
    };
  }
  if (
    upgrade !== undefined &&
    upgrade.canEdit &&
    matchIndex === input.editableOffset &&
    model.startsWith("gpt-") &&
    /^gpt-[a-z0-9.-]+$/u.test(upgrade.to)
  ) {
    return {
      finding: { ...base, kind: "upgrade", reason: upgrade.reason },
      replacement: { offset: matchIndex, old: model, next: upgrade.to },
    };
  }
  if (upgrade !== undefined) {
    return {
      finding: {
        ...base,
        kind: "review-usage",
        reason: upgrade.canEdit
          ? "Verify the caller, constraints and coupled references before migrating this use."
          : upgrade.reason,
      },
    };
  }
  return undefined;
}
