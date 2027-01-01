import type {
  PersonalObject,
  PersonalObjectStore,
} from "#src/league/personal/personal-object-store.ts";

/** The bucket in memory, with a step to run while a file is being written. */
export class MemoryPersonalObjects implements PersonalObjectStore {
  readonly files = new Map<string, Uint8Array>();
  readonly modified = new Map<string, Date>();
  duringPut: (() => Promise<void>) | undefined;
  beforeDelete: ((objectKey: string) => Promise<void>) | undefined;

  async put(object: PersonalObject): Promise<void> {
    const during = this.duringPut;
    this.duringPut = undefined;
    await during?.();
    this.files.set(object.objectKey, object.bytes);
  }

  async read(
    objectKey: string,
    _abortSignal?: AbortSignal,
  ): Promise<Uint8Array | null> {
    return await Promise.resolve(this.files.get(objectKey) ?? null);
  }

  async delete(objectKey: string): Promise<void> {
    await this.beforeDelete?.(objectKey);
    this.files.delete(objectKey);
  }

  async *list(prefix: string) {
    for (const key of this.files.keys()) {
      if (!key.startsWith(prefix)) continue;
      yield await Promise.resolve({
        key,
        lastModified: this.modified.get(key) ?? new Date(0),
      });
    }
  }
}
