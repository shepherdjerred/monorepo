const NETWORK_RETRIES = 40;
const NETWORK_RETRY_MS = 15_000;

/**
 * A batch runs for minutes to tens of minutes, long enough for a local network
 * blip (a failed DNS lookup, a reset connection) to land on a poll. A request
 * that did not complete is sent again when that is safe, so the
 * run waits the blip out instead of losing a paid batch.
 */
export async function retryingFetch(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(input, init);
    } catch (error: unknown) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      // A failed lookup never reached the API; a reset or timeout may have, so
      // only a read is sent again after one.
      const neverSent = ["ENOTFOUND", "EAI_AGAIN"].includes(code);
      const maybeSent = ["ECONNRESET", "ETIMEDOUT"].includes(code);
      const isRead = (init?.method ?? "GET") === "GET";
      const retryable = neverSent || (maybeSent && isRead);
      if (!retryable || attempt >= NETWORK_RETRIES) {
        throw error;
      }
      await Bun.sleep(NETWORK_RETRY_MS);
    }
  }
}
