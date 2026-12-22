import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const CORE_COPY_FILE = path.join(
  ROOT,
  "plugin",
  "core",
  "src",
  "main",
  "resources",
  "copy",
  "core.yml",
);
const MODULES_DIR = path.join(ROOT, "plugin", "modules");
const OWNED_DIR = path.join(ROOT, "server", "owned", "plugins", "TheStorm");

const OWNED_COPY_FILES = [
  "messages.yml",
  "quests.yml",
  "npcs.yml",
  "spells.yml",
  "tracks.yml",
  "towns.yml",
  "shops.yml",
  "arena.yml",
  "mobs.yml",
];

const OWNED_COPY_DIRS = ["deaths", "quests", "npcs", "sndbots/personalities"];

type CopyEntry = {
  source: string;
  content: string;
};

async function collectModuleCopy(): Promise<CopyEntry[]> {
  const entries: CopyEntry[] = [];
  const coreFile = Bun.file(CORE_COPY_FILE);
  if (await coreFile.exists()) {
    const raw = await coreFile.text();
    entries.push({
      source: path.relative(ROOT, CORE_COPY_FILE),
      content: raw.trimEnd(),
    });
  }
  const glob = new Bun.Glob("*/src/main/resources/copy/*.yml");
  const scanned = await Array.fromAsync(glob.scan({ cwd: MODULES_DIR }));
  const matches = scanned.toSorted();
  for (const rel of matches) {
    const full = path.join(MODULES_DIR, rel);
    const raw = await Bun.file(full).text();
    entries.push({ source: path.relative(ROOT, full), content: raw.trimEnd() });
  }
  return entries;
}

async function collectOwnedCopy(): Promise<CopyEntry[]> {
  const entries: CopyEntry[] = [];
  for (const rel of OWNED_COPY_FILES) {
    const full = path.join(OWNED_DIR, rel);
    const file = Bun.file(full);
    if (await file.exists()) {
      const raw = await file.text();
      entries.push({
        source: path.relative(ROOT, full),
        content: raw.trimEnd(),
      });
    }
  }
  const glob = new Bun.Glob("**/*.{yml,yaml}");
  for (const relDir of OWNED_COPY_DIRS) {
    const dir = path.join(OWNED_DIR, relDir);
    const scanned = await Array.fromAsync(glob.scan({ cwd: dir }));
    const matches = scanned.toSorted();
    for (const rel of matches) {
      const full = path.join(dir, rel);
      const raw = await Bun.file(full).text();
      entries.push({
        source: path.relative(ROOT, full),
        content: raw.trimEnd(),
      });
    }
  }
  return entries;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const includeContent = args.has("--include-content");
  const summaryOnly = args.has("--summary");

  const moduleEntries = await collectModuleCopy();
  const ownedEntries = includeContent ? await collectOwnedCopy() : [];
  const all = [...moduleEntries, ...ownedEntries];

  if (summaryOnly) {
    process.stdout.write(
      `Plugin copy catalogs: ${String(moduleEntries.length)}\n` +
        (includeContent
          ? `Server-owned YAML files: ${String(ownedEntries.length)}\n`
          : ""),
    );
    for (const entry of all) {
      const lines = entry.content
        .split("\n")
        .filter(
          (line) => line.trim() !== "" && !line.trim().startsWith("#"),
        ).length;
      process.stdout.write(`  ${entry.source} (${String(lines)} lines)\n`);
    }
    return;
  }

  const sections = all.map(
    (entry) => `## ${entry.source}\n\n\`\`\`yaml\n${entry.content}\n\`\`\``,
  );
  process.stdout.write(
    `# The Storm Copy Export\n\n` +
      `Plugin catalogs: ${String(moduleEntries.length)}` +
      (includeContent
        ? ` | Server-owned YAML: ${String(ownedEntries.length)}`
        : "") +
      `\n\n${sections.join("\n\n")}\n`,
  );
}

await main();
