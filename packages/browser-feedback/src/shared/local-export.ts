import type { TraceBundle } from "#domain/schemas.ts";

export function triggerFileDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = "noreferrer";
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15_000);
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex === -1) {
    throw new Error("Invalid data URL");
  }
  const header = dataUrl.slice(0, commaIndex);
  const base64 = dataUrl.slice(commaIndex + 1);
  const mimeMatch = /^data:([^;,]+)/u.exec(header);
  const mimeType = mimeMatch?.[1] ?? "application/octet-stream";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.codePointAt(index) ?? 0;
  }
  return new Blob([bytes], { type: mimeType });
}

export function exportLocalBundle(options: {
  readonly slug: string;
  readonly markdown: string;
  readonly trace: TraceBundle;
  readonly pngBlob?: Blob;
}): void {
  const stamp = new Date().toISOString().replaceAll(/[:.]/gu, "-").slice(0, 19);
  const prefix = `feedback-${options.slug}-${stamp}`;
  if (options.pngBlob !== undefined) {
    triggerFileDownload(options.pngBlob, `${prefix}.png`);
  }
  const traceBlob = new Blob([JSON.stringify(options.trace, null, 2)], {
    type: "application/json",
  });
  triggerFileDownload(traceBlob, `${prefix}-trace.json`);

  const mdBlob = new Blob([options.markdown], { type: "text/markdown" });
  triggerFileDownload(mdBlob, `${prefix}.md`);
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
