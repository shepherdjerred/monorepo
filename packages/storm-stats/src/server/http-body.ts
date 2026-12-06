export type BoundedBodyResult =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "too_large" };

export async function readBoundedBodyText(
  request: Request,
  maxBytes: number,
): Promise<BoundedBodyResult> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { kind: "too_large" };
    }
  }
  if (request.body === null) {
    return { kind: "ok", text: "" };
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  const decodedSegments: string[] = [];
  let received = 0;
  try {
    for (
      let step = await reader.read();
      !step.done;
      step = await reader.read()
    ) {
      received += step.value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        return { kind: "too_large" };
      }
      decodedSegments.push(decoder.decode(step.value, { stream: true }));
    }
    decodedSegments.push(decoder.decode());
  } finally {
    reader.releaseLock();
  }
  return { kind: "ok", text: decodedSegments.join("") };
}
