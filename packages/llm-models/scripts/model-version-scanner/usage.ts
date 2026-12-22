import { constants, open, realpath } from "node:fs/promises";
import path from "node:path";
import { classifyFinding } from "./usage-classify.ts";
import {
  builtInCodexSettings,
  catalogPath,
  cliModelContext,
  codexDefaultPath,
  codexModelOffset,
  dynamicModelUses,
  historical,
  isComment,
  locations,
  modelContext,
  modelPatterns,
  parsePins,
  pinPath,
  type Edit,
  type Finding,
  type Pin,
  type Replacement,
  type ScanContext,
  type Upgrade,
} from "./usage-rules.ts";

const concurrency = 16;

async function trackedFiles(repo: string): Promise<string[]> {
  const git = Bun.spawn(["git", "ls-files", "--stage", "-z", "--full-name"], {
    cwd: repo,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [output, error, status] = await Promise.all([
    new Response(git.stdout).text(),
    new Response(git.stderr).text(),
    git.exited,
  ]);
  if (status !== 0) throw new Error(`git ls-files failed: ${error.trim()}`);

  const paths: string[] = [];
  for (const entry of output.split("\0")) {
    if (entry === "") continue;
    const separator = entry.indexOf("\t");
    const [mode, , stage] = entry.slice(0, separator).split(" ");
    const filePath = entry.slice(separator + 1);
    if (filePath.startsWith("sandbox/archive/")) continue;
    if (stage !== "0") throw new Error(`Unmerged tracked path: ${filePath}`);
    if (mode === "100644" || mode === "100755") paths.push(filePath);
  }
  return paths.toSorted();
}

function makeReader(repo: string) {
  const directories = new Map<string, Promise<string>>();
  return async (filePath: string): Promise<string | undefined> => {
    const fullPath = path.join(repo, filePath);
    const parent = path.dirname(fullPath);
    let resolved = directories.get(parent);
    if (resolved === undefined) {
      resolved = realpath(parent);
      directories.set(parent, resolved);
    }
    if ((await resolved) !== parent) {
      throw new Error(
        `Tracked file's parent resolves through a symlink: ${filePath}`,
      );
    }

    const file = await open(
      fullPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const fileStat = await file.stat();
      if (!fileStat.isFile()) {
        throw new Error(
          `Tracked path is no longer a regular file: ${filePath}`,
        );
      }
      const bytes = await file.readFile();
      if (bytes.includes(0)) return undefined;
      try {
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
      } catch {
        return undefined;
      }
    } finally {
      await file.close();
    }
  };
}

function isExplicitContext(
  before: string,
  after: string,
  knownFamily: boolean,
): boolean {
  return (
    modelContext.test(before) &&
    (knownFamily ||
      /^\s*(?:['"`,;)\]}#]|$)/u.test(after) ||
      cliModelContext.test(before))
  );
}

function isQuotedKnownFamily(input: {
  ctx: ScanContext;
  model: string;
  knownFamily: boolean;
  text: string;
  column: number;
  after: string;
}): boolean {
  const quote = input.text[input.column - 1] ?? "";
  const surroundedByQuotes = /['"`]/u.test(quote) && quote === input.after[0];
  return (
    input.knownFamily &&
    surroundedByQuotes &&
    input.model.length > 4 &&
    input.ctx.known.has(input.model)
  );
}

function inspectMatch(input: {
  ctx: ScanContext;
  filePath: string;
  content: string;
  match: RegExpExecArray;
  findLine: ReturnType<typeof locations>;
  historicalFile: boolean;
  skillInstruction: boolean;
  editableOffset: number | undefined;
}): { finding: Finding; replacement?: Replacement } | undefined {
  const { ctx, match, content } = input;
  const model = match[0];
  const hasUpgrade = Object.hasOwn(ctx.upgrades, model);
  if (!hasUpgrade && ctx.catalog.has(model)) return undefined;
  // Unrecognized title case tokens are display names, not provider IDs.
  if (!hasUpgrade && model !== model.toLowerCase() && !ctx.known.has(model)) {
    return undefined;
  }
  const { line, lineStart, text } = input.findLine(match.index);
  const column = match.index - lineStart;
  const before = content.slice(Math.max(0, match.index - 512), match.index);
  const knownFamily = ctx.patterns.family.test(model);
  const after = text.slice(column + model.length);
  const explicit = isExplicitContext(before, after, knownFamily);
  if (
    !hasUpgrade &&
    !explicit &&
    !isQuotedKnownFamily({ ctx, model, knownFamily, text, column, after })
  ) {
    return undefined;
  }
  const historicalReference =
    (input.historicalFile && !(explicit && input.skillInstruction)) ||
    isComment(text);
  return classifyFinding({
    ctx,
    filePath: input.filePath,
    line,
    model,
    matchIndex: match.index,
    before,
    historicalReference,
    editableOffset: input.editableOffset,
  });
}

function scanFile(
  ctx: ScanContext,
  filePath: string,
  content: string,
): { findings: Finding[]; edit?: Edit } {
  const findings: Finding[] = [];
  const findLine = locations(content);
  const historicalFile = historical(filePath);
  const skillInstruction = /(?:^|\/)skills\/(?:[^/]+\/)+SKILL\.md$/iu.test(
    filePath,
  );
  const editableOffset = codexModelOffset(
    filePath,
    content,
    ctx.builtInDefaultProvider,
  );
  const replacements: Replacement[] = [];
  const matches = ctx.patterns.search.test(content)
    ? content.matchAll(ctx.patterns.candidates)
    : [];

  for (const match of matches) {
    const classified = inspectMatch({
      ctx,
      filePath,
      content,
      match,
      findLine,
      historicalFile,
      skillInstruction,
      editableOffset,
    });
    if (classified === undefined) continue;
    findings.push(classified.finding);
    if (classified.replacement !== undefined) {
      replacements.push(classified.replacement);
    }
  }

  if (!historicalFile) findings.push(...dynamicModelUses(filePath, content));
  if (replacements.length === 0) return { findings };

  let after = content;
  for (const { offset, old, next } of replacements.toReversed()) {
    after = after.slice(0, offset) + next + after.slice(offset + old.length);
  }
  return { findings, edit: { path: filePath, before: content, after } };
}

async function loadPins(
  files: readonly string[],
  read: (filePath: string) => Promise<string | undefined>,
): Promise<Map<string, Pin>> {
  if (!files.includes(pinPath)) return new Map<string, Pin>();
  const pinContent = await read(pinPath);
  if (pinContent === undefined) {
    throw new Error(`${pinPath} must be UTF-8 text`);
  }
  return parsePins(pinContent, new Set(files));
}

function expiredPinFindings(
  pins: ReadonlyMap<string, Pin>,
  date: string,
): Finding[] {
  const findings: Finding[] = [];
  for (const pin of pins.values()) {
    if (pin.expiresAt <= date) {
      findings.push({
        kind: "expired-pin",
        model: pin.id,
        path: pin.path,
        line: 1,
        reason: `Pin expired ${pin.expiresAt}: ${pin.reason}`,
      });
    }
  }
  return findings;
}

export async function scanUsage(
  checkout: string,
  knownIds: readonly string[],
  upgrades: Readonly<Record<string, Upgrade>>,
  catalogIds: readonly string[] = knownIds,
): Promise<{ findings: Finding[]; edits: Edit[]; scannedFiles: number }> {
  const repo = await realpath(checkout);
  const files = await trackedFiles(repo);
  const read = makeReader(repo);
  const builtInDefaultProvider =
    !files.includes(codexDefaultPath) ||
    builtInCodexSettings(await read(codexDefaultPath)) !== undefined;
  const pins = await loadPins(files, read);
  const date = new Date().toISOString().slice(0, 10);
  const ctx: ScanContext = {
    date,
    catalog: new Set(catalogIds),
    known: new Set(knownIds),
    upgrades,
    pins,
    patterns: modelPatterns(
      new Set([...knownIds, ...catalogIds, ...Object.keys(upgrades)]),
    ),
    builtInDefaultProvider,
  };
  const findings = expiredPinFindings(pins, date);
  const edits: Edit[] = [];
  let scannedFiles = 0;

  for (let start = 0; start < files.length; start += concurrency) {
    const batch = await Promise.all(
      files
        .slice(start, start + concurrency)
        .map(async (filePath) => ({ filePath, content: await read(filePath) })),
    );
    for (const { filePath, content } of batch) {
      if (content === undefined) continue;
      scannedFiles += 1;
      if (filePath === catalogPath || filePath === pinPath) continue;
      const scanned = scanFile(ctx, filePath, content);
      findings.push(...scanned.findings);
      if (scanned.edit !== undefined) edits.push(scanned.edit);
    }
  }
  return { findings, edits, scannedFiles };
}
