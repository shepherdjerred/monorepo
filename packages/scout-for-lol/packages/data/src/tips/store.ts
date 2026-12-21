import { mkdir, rename } from "node:fs/promises";
import {
  GLOSSARY_FILE_PATH,
  type GlossaryEntry,
  type GlossaryFile,
  GlossaryFileSchema,
  type GlossaryId,
  TIP_FILE_SCHEMA_VERSION,
} from "#src/tips/schema.ts";

/**
 * Read and write the generated glossary on disk (`generated/glossary.json`).
 * Loaded on first use, updated in memory, and written back (sorted,
 * schema-checked) only when changed.
 */

export type TipStore = {
  glossary: () => Promise<ReadonlyMap<GlossaryId, GlossaryEntry>>;
  /** Add entries whose ids are not in the glossary yet; existing ids win. */
  addGlossaryEntries: (entries: readonly GlossaryEntry[]) => Promise<void>;
  /** Write the glossary if it changed. */
  flush: () => Promise<void>;
};

/** Format a JSON value for a file; scripts may pass Prettier/oxfmt formatting. */
export type FormatJson = (path: string, value: unknown) => Promise<string>;

const plainJson: FormatJson = (_path, value) =>
  Promise.resolve(`${JSON.stringify(value, null, 2)}\n`);

async function readJsonFile(path: string): Promise<unknown> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return undefined;
  }
  const value: unknown = await file.json();
  return value;
}

async function writeAtomically(path: string, text: string): Promise<void> {
  await mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await Bun.write(temporary, text);
  await rename(temporary, path);
}

export function createTipStore(options: {
  directory: string;
  format?: FormatJson;
}): TipStore {
  const { directory } = options;
  const format = options.format ?? plainJson;
  let glossaryFile: GlossaryFile | undefined;
  /** Pending schema-checked snapshot of `glossary.json` when changed. */
  let dirtySnapshot: (() => unknown) | undefined;

  async function glossaryState(): Promise<GlossaryFile> {
    if (glossaryFile !== undefined) {
      return glossaryFile;
    }
    const raw = await readJsonFile(`${directory}/${GLOSSARY_FILE_PATH}`);
    glossaryFile = GlossaryFileSchema.parse(
      raw ?? { schemaVersion: TIP_FILE_SCHEMA_VERSION, entries: [] },
    );
    return glossaryFile;
  }

  let flushing: Promise<void> | undefined;

  async function writeDirty(): Promise<void> {
    const snapshot = dirtySnapshot;
    if (snapshot === undefined) {
      return;
    }
    await writeAtomically(
      `${directory}/${GLOSSARY_FILE_PATH}`,
      await format(GLOSSARY_FILE_PATH, snapshot()),
    );
    // An update while this write was in flight replaced the snapshot; keep it
    // queued, because the bytes just written do not include it.
    if (dirtySnapshot === snapshot) {
      dirtySnapshot = undefined;
    }
  }

  return {
    glossary: async () => {
      const file = await glossaryState();
      return new Map(file.entries.map((entry) => [entry.id, entry]));
    },
    addGlossaryEntries: async (entries) => {
      const file = await glossaryState();
      const known = new Set(file.entries.map((entry) => entry.id));
      const added = entries.filter((entry) => !known.has(entry.id));
      if (added.length === 0) {
        return;
      }
      file.entries = [...file.entries, ...added].toSorted((left, right) =>
        left.id < right.id ? -1 : 1,
      );
      dirtySnapshot = () => GlossaryFileSchema.parse(file);
    },
    flush: async () => {
      // One writer at a time, so two flushes never race on the same file.
      let pending = flushing;
      while (pending !== undefined) {
        await pending;
        pending = flushing;
      }
      flushing = writeDirty();
      try {
        await flushing;
      } finally {
        flushing = undefined;
      }
    },
  };
}
