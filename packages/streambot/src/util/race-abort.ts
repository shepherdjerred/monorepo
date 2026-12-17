/** Reject with the abort reason when `signal` aborts, even if `work` never settles. */
export async function raceAbort<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  let removeAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Operation aborted", { cause: signal.reason }),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbort = () => {
      signal.removeEventListener("abort", onAbort);
    };
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    removeAbort?.();
  }
}
