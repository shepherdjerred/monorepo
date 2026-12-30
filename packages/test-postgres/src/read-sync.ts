import { readFileSync, writeFileSync } from "node:fs";

/**
 * Cross-platform synchronous file I/O for callers that must stay synchronous
 * (migration hashing, lock-file PID writes, and stopped-cluster PG_VERSION
 * checks). `Bun.mmap` throws `mmapFile is not supported on Windows`, and
 * `Bun.file().bytes()` / `Bun.write()` are async.
 */
export function readFileBytesSync(filePath: string): Uint8Array {
  return readFileSync(filePath);
}

export function readFileTextSync(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

export function writeFileTextSync(filePath: string, content: string): void {
  writeFileSync(filePath, content, "utf8");
}
