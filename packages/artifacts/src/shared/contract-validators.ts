import type { z } from "zod";

export function hasControlCharacter(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0x7f || code < 0x20) return true;
  }
  return false;
}

export function validateBoardIndex(
  index: {
    pages: readonly unknown[];
    frames: Record<string, { page: number }>;
    notes: Record<string, { page: number }>;
    order: readonly string[];
  },
  context: z.RefinementCtx,
): void {
  const pages = index.pages.length;
  for (const [id, frame] of Object.entries(index.frames))
    if (frame.page >= pages)
      context.addIssue({
        code: "custom",
        path: ["frames", id, "page"],
        message: "page is not in pages",
      });
  for (const [id, note] of Object.entries(index.notes))
    if (note.page >= pages)
      context.addIssue({
        code: "custom",
        path: ["notes", id, "page"],
        message: "page is not in pages",
      });
  const seen = new Set<string>();
  for (const [position, id] of index.order.entries()) {
    if (seen.has(id))
      context.addIssue({
        code: "custom",
        path: ["order", position],
        message: "duplicate id in order",
      });
    seen.add(id);
    if (!(id in index.frames) && !(id in index.notes))
      context.addIssue({
        code: "custom",
        path: ["order", position],
        message: "id is neither a frame nor a note",
      });
  }
}

export function validateUploadFiles(
  request: {
    entryPath: string;
    files: readonly { path: string }[];
  },
  context: z.RefinementCtx,
): void {
  const paths = new Set<string>();
  for (const [position, file] of request.files.entries()) {
    if (paths.has(file.path))
      context.addIssue({
        code: "custom",
        path: ["files", position, "path"],
        message: "duplicate path",
      });
    paths.add(file.path);
  }
  if (!paths.has(request.entryPath))
    context.addIssue({
      code: "custom",
      path: ["entryPath"],
      message: "entryPath is not in files",
    });
}
