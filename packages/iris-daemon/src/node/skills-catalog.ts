import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type IrisSkillSource = "builtin" | "local";

export type IrisSkillSummary = {
  readonly filename: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly source: IrisSkillSource;
  readonly displayPath: string;
};

type ParsedFrontmatter = {
  readonly name?: string;
  readonly description?: string;
  readonly body: string;
};

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isBlockScalarHeader(rawVal: string): boolean {
  return (
    rawVal === "" ||
    rawVal === ">" ||
    rawVal === "|" ||
    rawVal === ">-" ||
    rawVal === "|-"
  );
}

function findFrontmatterCloseIndex(lines: readonly string[]): number {
  for (let idx = 1; idx < lines.length; idx += 1) {
    const trimmed = lines[idx]?.trim();
    if (trimmed === "---" || trimmed === "...") {
      return idx;
    }
  }
  return -1;
}

function readIndentedBlock(
  lines: readonly string[],
  startIdx: number,
  closeIdx: number,
): { readonly value: string; readonly lastIdx: number } {
  const blockLines: string[] = [];
  let idx = startIdx;
  while (idx + 1 < closeIdx && /^\s+\S/u.test(lines[idx + 1] ?? "")) {
    idx += 1;
    blockLines.push((lines[idx] ?? "").trim());
  }
  return { value: blockLines.join(" ").trim(), lastIdx: idx };
}

function parseFrontmatterFieldLine(
  line: string,
): { readonly key: string; readonly rawVal: string } | null {
  const colonIdx = line.indexOf(":");
  if (colonIdx <= 0) return null;
  const key = line.slice(0, colonIdx);
  if (!/^[\w-]+$/u.test(key)) return null;
  return {
    key: key.toLowerCase(),
    rawVal: line.slice(colonIdx + 1).trim(),
  };
}

function extractFrontmatterFields(
  lines: readonly string[],
  closeIdx: number,
): { readonly name?: string; readonly description?: string } {
  let name: string | undefined;
  let description: string | undefined;

  for (let idx = 1; idx < closeIdx; idx += 1) {
    const parsed = parseFrontmatterFieldLine(lines[idx] ?? "");
    if (parsed === null) continue;
    let val: string;
    if (isBlockScalarHeader(parsed.rawVal)) {
      const block = readIndentedBlock(lines, idx, closeIdx);
      idx = block.lastIdx;
      val = block.value;
    } else {
      val = unquoteYamlScalar(parsed.rawVal);
    }
    if (val === "") continue;
    if (parsed.key === "name") name = val;
    if (parsed.key === "description") description = val;
  }

  return {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
  };
}

function parseFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.startsWith("\u{FEFF}") ? raw.slice(1) : raw;
  const lines = normalized.split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") {
    return { body: normalized };
  }

  const closeIdx = findFrontmatterCloseIndex(lines);
  if (closeIdx === -1) {
    return { body: normalized };
  }

  return {
    ...extractFrontmatterFields(lines, closeIdx),
    body: lines.slice(closeIdx + 1).join("\n"),
  };
}

function stripFencedCodeLines(lines: readonly string[]): readonly string[] {
  const result: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      result.push("");
      continue;
    }
    if (!inFence) {
      result.push(trimmed);
    }
  }
  return result;
}

function isNonParagraphLine(trimmed: string): boolean {
  return (
    trimmed === "" ||
    /^#{1,6}\s+/u.test(trimmed) ||
    /^[-*_]{3,}\s*$/u.test(trimmed)
  );
}

function extractFirstHeading(lines: readonly string[]): string | undefined {
  for (const trimmed of lines) {
    if (!/^#\s+/u.test(trimmed)) continue;
    const heading = trimmed.replace(/^#\s+/u, "").replace(/#+$/u, "").trim();
    if (heading !== "") return heading;
  }
  return undefined;
}

function extractFirstSentence(lines: readonly string[]): string {
  const paraLines: string[] = [];
  for (const trimmed of lines) {
    if (isNonParagraphLine(trimmed)) {
      if (paraLines.length > 0) break;
      continue;
    }
    const cleaned = trimmed.replace(/^(?:[-*+>]|\d+\.)\s+/u, "").trim();
    if (cleaned !== "") {
      paraLines.push(cleaned);
    }
  }

  const paragraph = paraLines.join(" ").replaceAll(/\s+/gu, " ").trim();
  if (paragraph === "") return "";
  const match = /^(.+?[.!?])(?:\s|$)/u.exec(paragraph);
  return (match?.[1] ?? paragraph).slice(0, 240).trim();
}

function formatSkillDisplayPath(
  filename: string,
  source: IrisSkillSource,
): string {
  return source === "builtin"
    ? `~/.iris/app/skills/${filename}`
    : `~/.iris/skills/${filename}`;
}

export function parseSkillMarkdown(
  filename: string,
  raw: string,
  source: IrisSkillSource = "local",
): IrisSkillSummary {
  const slug = filename.replace(/\.md$/u, "");
  const frontmatter = parseFrontmatter(raw);
  const bodyLines = stripFencedCodeLines(frontmatter.body.split(/\r?\n/u));
  const name = frontmatter.name ?? extractFirstHeading(bodyLines) ?? slug;
  const description =
    frontmatter.description ?? extractFirstSentence(bodyLines);
  return {
    filename,
    slug,
    name,
    description,
    source,
    displayPath: formatSkillDisplayPath(filename, source),
  };
}

async function readSkillsFromDir(
  skillsDir: string,
  source: IrisSkillSource,
): Promise<readonly IrisSkillSummary[]> {
  const entries = await readdir(skillsDir, { withFileTypes: true }).catch(
    () => [],
  );

  const skills: IrisSkillSummary[] = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(".md")) continue;
    const filePath = path.join(skillsDir, entry.name);
    if (!entry.isFile()) {
      if (!entry.isSymbolicLink()) continue;
      const target = await stat(filePath).catch(() => null);
      if (target?.isFile() !== true) continue;
    }
    const raw = await readFile(filePath, "utf8").catch(() => null);
    if (raw === null) continue;
    skills.push(parseSkillMarkdown(entry.name, raw, source));
  }
  return skills;
}

export async function listIrisSkills(
  irisHome: string,
): Promise<readonly IrisSkillSummary[]> {
  const [builtinSkills, localSkills] = await Promise.all([
    readSkillsFromDir(path.join(irisHome, "app", "skills"), "builtin"),
    readSkillsFromDir(path.join(irisHome, "skills"), "local"),
  ]);

  const byFilename = new Map<string, IrisSkillSummary>();
  for (const skill of builtinSkills) {
    byFilename.set(skill.filename, skill);
  }
  for (const skill of localSkills) {
    byFilename.set(skill.filename, skill);
  }

  return [...byFilename.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}
