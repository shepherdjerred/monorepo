import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  TagSchema,
  type CreateTagInput,
  type Tag,
  type UpdateTagInput,
} from "@shepherdjerred/iris-protocol/sessions";
import { z } from "zod";

const TagsFileSchema = z.object({
  version: z.literal(1).default(1),
  tags: z.array(TagSchema).default([]),
  sessionTags: z.record(z.string(), z.array(z.string().min(1))).default({}),
});

export class TagConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TagConflictError";
  }
}

export class TagNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TagNotFoundError";
  }
}

function sortTags(tags: readonly Tag[]): Tag[] {
  return [...tags].toSorted((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

export class FileTagStore {
  private readonly filePath: string;
  private tags: Tag[] = [];
  private sessionTags = new Map<string, string[]>();

  constructor(irisHome: string) {
    this.filePath = path.join(irisHome, "tags.json");
  }

  async initialize(): Promise<void> {
    if (!(await Bun.file(this.filePath).exists())) {
      this.tags = [];
      this.sessionTags = new Map();
      return;
    }
    const raw = await readFile(this.filePath, "utf8");
    const parsed = TagsFileSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      this.tags = sortTags(parsed.data.tags);
      this.sessionTags = new Map(Object.entries(parsed.data.sessionTags));
    } else {
      this.tags = [];
      this.sessionTags = new Map();
    }
  }

  list(): readonly Tag[] {
    return this.tags;
  }

  has(id: string): boolean {
    return this.tags.some((tag) => tag.id === id);
  }

  getSessionTagIds(sessionId: string): readonly string[] {
    const valid = new Set(this.tags.map((t) => t.id));
    return (this.sessionTags.get(sessionId) ?? []).filter((id) =>
      valid.has(id),
    );
  }

  async setSessionTagIds(
    sessionId: string,
    tagIds: readonly string[],
  ): Promise<void> {
    const valid = new Set(this.tags.map((t) => t.id));
    const cleaned = [...new Set(tagIds)].filter((id) => valid.has(id));
    const current = this.sessionTags.get(sessionId) ?? [];
    if (
      current.length === cleaned.length &&
      current.every((id, idx) => id === cleaned[idx])
    ) {
      return;
    }
    if (cleaned.length === 0) {
      this.sessionTags.delete(sessionId);
    } else {
      this.sessionTags.set(sessionId, cleaned);
    }
    await this.persist();
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    const payload = `${JSON.stringify({ version: 1, tags: this.tags, sessionTags: Object.fromEntries(this.sessionTags) }, null, 2)}\n`;
    await writeFile(tmpPath, payload, "utf8");
    await rename(tmpPath, this.filePath);
  }

  async create(input: CreateTagInput): Promise<Tag> {
    const name = input.name.trim();
    const lower = name.toLowerCase();
    if (this.tags.some((tag) => tag.name.toLowerCase() === lower)) {
      throw new TagConflictError(`Tag "${name}" already exists`);
    }
    const tag = TagSchema.parse({
      id: `tag-${crypto.randomUUID().slice(0, 8)}`,
      name,
      color: input.color.trim().toLowerCase(),
      createdAt: new Date().toISOString(),
    });
    this.tags = sortTags([...this.tags, tag]);
    await this.persist();
    return tag;
  }

  async update(input: UpdateTagInput): Promise<Tag> {
    const existing = this.tags.find((tag) => tag.id === input.id);
    if (existing === undefined) {
      throw new TagNotFoundError(`Tag not found: ${input.id}`);
    }
    const nextName =
      input.name === undefined ? existing.name : input.name.trim();
    const lower = nextName.toLowerCase();
    if (
      this.tags.some(
        (tag) => tag.id !== input.id && tag.name.toLowerCase() === lower,
      )
    ) {
      throw new TagConflictError(`Tag "${nextName}" already exists`);
    }
    const updated = TagSchema.parse({
      ...existing,
      name: nextName,
      color:
        input.color === undefined
          ? existing.color
          : input.color.trim().toLowerCase(),
    });
    this.tags = sortTags(
      this.tags.map((tag) => (tag.id === input.id ? updated : tag)),
    );
    await this.persist();
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    const next = this.tags.filter((tag) => tag.id !== id);
    if (next.length === this.tags.length) return false;
    this.tags = next;
    for (const [sid, ids] of this.sessionTags.entries()) {
      const remaining = ids.filter((tid) => tid !== id);
      if (remaining.length === 0) this.sessionTags.delete(sid);
      else this.sessionTags.set(sid, remaining);
    }
    await this.persist();
    return true;
  }
}
