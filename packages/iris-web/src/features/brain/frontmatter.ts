export type SkillFrontmatterMeta = {
  readonly name?: string;
  readonly description?: string;
  readonly version?: string;
  readonly platforms?: readonly string[];
};

export type ParsedSkillMarkdown = {
  readonly meta: SkillFrontmatterMeta;
  readonly body: string;
};

type MutableSkillMeta = {
  name?: string;
  description?: string;
  version?: string;
  platforms?: readonly string[];
};

const FRONTMATTER_RE =
  /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/u;
const TOP_KEY_RE = /^([\w-]+)[ \t]*:(.*)$/u;
const BLOCK_SCALAR_RE = /^[|>][+-]?$/u;
const LIST_ITEM_RE = /^[ \t]+-[ \t]+(\S.*)$/u;

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed.at(-1);
    if (first === '"' && last === '"') {
      return trimmed.slice(1, -1).replaceAll(/\\(["\\])/gu, "$1");
    }
    if (first === "'" && last === "'") {
      return trimmed.slice(1, -1).replaceAll("''", "'");
    }
  }
  return trimmed;
}

function parseInlineList(raw: string): readonly string[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner === "") return [];
    return inner
      .split(",")
      .map((entry) => unquoteYamlScalar(entry))
      .filter((entry) => entry !== "");
  }
  const single = unquoteYamlScalar(trimmed);
  return single === "" ? [] : [single];
}

function parseBlockList(block: readonly string[]): readonly string[] {
  const items: string[] = [];
  for (const entry of block) {
    const rawItem = LIST_ITEM_RE.exec(entry)?.[1];
    if (rawItem === undefined) continue;
    const cleaned = unquoteYamlScalar(rawItem);
    if (cleaned !== "") items.push(cleaned);
  }
  return items;
}

function collectIndentedLines(
  lines: readonly string[],
  startIdx: number,
): { readonly block: readonly string[]; readonly nextIdx: number } {
  const block: string[] = [];
  let idx = startIdx;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (line.trim() === "") {
      block.push("");
      idx += 1;
      continue;
    }
    if (!/^[ \t]+/u.test(line)) break;
    block.push(line);
    idx += 1;
  }
  while (block.length > 0 && block.at(-1) === "") {
    block.pop();
  }
  return { block, nextIdx: idx };
}

function dedentBlock(block: readonly string[]): readonly string[] {
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of block) {
    if (line.trim() === "") continue;
    const indent = /^[ \t]*/u.exec(line)?.[0].length ?? 0;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent)) return [];
  return block.map((line) => (line.trim() === "" ? "" : line.slice(minIndent)));
}

function formatBlockScalar(
  indicator: string,
  block: readonly string[],
): string {
  const dedented = dedentBlock(block);
  if (indicator.startsWith("|")) return dedented.join("\n").trim();
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of dedented) {
    if (line === "") {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
    } else {
      current.push(line.trim());
    }
  }
  if (current.length > 0) paragraphs.push(current.join(" "));
  return paragraphs.join("\n\n").trim();
}

function resolveScalarValue(rest: string, block: readonly string[]): string {
  if (BLOCK_SCALAR_RE.test(rest)) return formatBlockScalar(rest, block);
  const cont = block.map((entry) => entry.trim()).filter((e) => e !== "");
  if (rest === "") return cont.join(" ");
  const base = unquoteYamlScalar(rest);
  return cont.length === 0 ? base : `${base} ${cont.join(" ")}`.trim();
}

function applyYamlField(
  meta: MutableSkillMeta,
  key: string,
  rest: string,
  block: readonly string[],
): void {
  if (key === "platforms") {
    const parsed = rest === "" ? parseBlockList(block) : parseInlineList(rest);
    if (parsed.length > 0) meta.platforms = parsed;
    return;
  }
  const value = resolveScalarValue(rest, block);
  if (value === "") return;
  switch (key) {
    case "name": {
      meta.name = value;
      break;
    }
    case "description": {
      meta.description = value;
      break;
    }
    case "version": {
      meta.version = value;
      break;
    }
    default: {
      break;
    }
  }
}

function parseYamlFields(rawYaml: string): SkillFrontmatterMeta {
  const lines = rawYaml.split(/\r?\n/u);
  const meta: MutableSkillMeta = {};
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    idx += 1;
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const keyMatch = TOP_KEY_RE.exec(line);
    if (keyMatch === null) continue;
    const { block, nextIdx } = collectIndentedLines(lines, idx);
    idx = nextIdx;
    applyYamlField(
      meta,
      (keyMatch[1] ?? "").toLowerCase(),
      (keyMatch[2] ?? "").trim(),
      block,
    );
  }
  return meta;
}

export function parseSkillFrontmatter(markdown: string): ParsedSkillMarkdown {
  const normalized = markdown.startsWith("\u{FEFF}")
    ? markdown.slice(1)
    : markdown;
  const match = FRONTMATTER_RE.exec(normalized);
  if (match === null) return { meta: {}, body: markdown };
  const rawYaml = match[1] ?? "";
  const body = normalized.slice(match[0].length).replace(/^(?:\r?\n)+/u, "");
  return { meta: parseYamlFields(rawYaml), body };
}

export function formatSkillMetaChips(
  meta: SkillFrontmatterMeta,
): readonly string[] {
  return [
    ...(meta.version === undefined
      ? []
      : [`v${meta.version.replace(/^v/iu, "")}`]),
    ...(meta.platforms ?? []),
  ];
}

export function stripInlineMarkdown(text: string): string {
  if (text === "") return "";
  const codeSpans: string[] = [];
  let result = text
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replaceAll(/`+([^`]+)`+/gu, (_full, inner: string) => {
      const token = `\u{E000}C${String(codeSpans.length)}\u{E001}`;
      codeSpans.push(inner);
      return token;
    });

  for (let pass = 0; pass < 2; pass += 1) {
    result = result
      .replaceAll(/\*\*([^*]+)\*\*/gu, "$1")
      .replaceAll(/\b__([^_]+)__\b/gu, "$1")
      .replaceAll(/(?<!\*)\*([^*]+)\*(?!\*)/gu, "$1")
      .replaceAll(/\b_([^_]+)_\b/gu, "$1")
      .replaceAll(/~~([^~]+)~~/gu, "$1");
  }

  return result
    .replaceAll("**", "")
    .replaceAll(/\u{E000}C(\d+)\u{E001}/gu, (_full, indexStr: string) => {
      return codeSpans[Number(indexStr)] ?? "";
    })
    .replaceAll(/\s+/gu, " ")
    .trim();
}

export type BrainDocName =
  | "MEMORY.md"
  | "SOUL.md"
  | "HEARTBEAT.md"
  | "PROACTIVE_PREFERENCES.md";

export const BRAIN_DOC_DESCRIPTIONS: Readonly<Record<BrainDocName, string>> = {
  "MEMORY.md": "Long-term facts and standing context across chats.",
  "SOUL.md": "Persona, voice, boundaries, and operating style.",
  "HEARTBEAT.md": "Rules and checks for proactive heartbeat runs.",
  "PROACTIVE_PREFERENCES.md":
    "Quiet hours, urgency thresholds, and muted topics.",
};

export const formatBrainDocBytes = (bytes: number): string =>
  bytes < 1024 ? `${String(bytes)} B` : `${(bytes / 1024).toFixed(1)} KB`;
