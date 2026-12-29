import { highlightCode, type HighlightedLine } from "./shiki-highlighter.ts";

export type HighlightRequest = {
  readonly id: number;
  readonly code: string;
  readonly language: string;
};

export type HighlightReply = { readonly id: number } & (
  | { readonly lines: readonly HighlightedLine[] }
  | { readonly error: string }
);

async function replyToHighlight({
  id,
  code,
  language,
}: HighlightRequest): Promise<void> {
  let reply: HighlightReply;
  try {
    reply = { id, lines: await highlightCode(code, language) };
  } catch (error) {
    reply = {
      id,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  globalThis.postMessage(reply);
}

globalThis.addEventListener(
  "message",
  (event: MessageEvent<HighlightRequest>) => {
    void replyToHighlight(event.data);
  },
);
