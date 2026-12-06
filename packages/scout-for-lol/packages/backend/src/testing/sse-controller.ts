/** Mirrors the runtime: writing to a closed controller throws. */
export function fakeSseController() {
  const chunks: string[] = [];
  let closed = false;
  const decoder = new TextDecoder();
  return {
    chunks,
    isClosed: () => closed,
    enqueue(chunk: Uint8Array) {
      if (closed) {
        throw new TypeError("Invalid state: Controller is already closed");
      }
      chunks.push(decoder.decode(chunk));
    },
    close() {
      if (closed) {
        throw new TypeError("Invalid state: Controller is already closed");
      }
      closed = true;
    },
  };
}
