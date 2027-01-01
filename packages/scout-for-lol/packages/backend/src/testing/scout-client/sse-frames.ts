import { z } from "zod";

const BytesSchema = z.instanceof(Uint8Array);

export type Frame = { readonly event: string; readonly data: unknown };

/** Read SSE frames from a response one at a time, as the client does. */
export function sseFrames(response: Response) {
  if (response.body === null) throw new Error("stream has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  return {
    async next(): Promise<Frame | null> {
      for (;;) {
        const end = buffered.indexOf("\n\n");
        if (end !== -1) {
          const [eventLine = "", dataLine = ""] = buffered
            .slice(0, end)
            .split("\n");
          buffered = buffered.slice(end + 2);
          const data: unknown = JSON.parse(dataLine.slice("data: ".length));
          return { event: eventLine.slice("event: ".length), data };
        }
        const chunk = await reader.read();
        if (chunk.done) return null;
        buffered += decoder.decode(BytesSchema.parse(chunk.value), {
          stream: true,
        });
      }
    },
    cancel: () => reader.cancel(),
  };
}
