import { z } from "zod";

/** One run of text: its left edge, its width and the text. */
export type PdfRun = [left: number, width: number, text: string];
/** Lines run from top to bottom, and runs from left to right. */
export type PdfPage = PdfRun[][];

const TextItemSchema = z.object({
  str: z.string().refine((text) => text.trim() !== ""),
  width: z.number(),
  transform: z.array(z.number()).length(6),
});

/** Runs this close vertically, in points, are on one line. */
const LINE_TOLERANCE = 3;

const tenths = (value: number) => Math.round(value * 10) / 10;

async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ]);
  // pdf.js otherwise loads its worker by path, which a compiled toolkit lacks.
  Object.assign(globalThis, { pdfjsWorker: worker });
  return pdfjs;
}

function toLines(items: readonly unknown[]): PdfPage {
  const lines: { readonly y: number; readonly runs: PdfRun[] }[] = [];
  for (const item of items) {
    // Marked-content entries have no text or position.
    const parsed = TextItemSchema.safeParse(item);
    if (!parsed.success) continue;
    const { str, width, transform } = parsed.data;
    const [x = 0, y = 0] = transform.slice(4);
    const run: PdfRun = [tenths(x), tenths(width), str];
    const line = lines.find((entry) => Math.abs(entry.y - y) <= LINE_TOLERANCE);
    if (line === undefined) lines.push({ y, runs: [run] });
    else line.runs.push(run);
  }
  return lines
    .toSorted((a, b) => b.y - a.y)
    .map((line) => line.runs.toSorted((a, b) => a[0] - b[0]));
}

/** Reads a PDF's text layer, keeping where each run sits on its line. */
export async function readPdfLines(data: Uint8Array): Promise<PdfPage[]> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    // pdf.js takes ownership of the buffer it is given.
    data: new Uint8Array(data),
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    const pages: PdfPage[] = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      pages.push(toLines(content.items));
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
