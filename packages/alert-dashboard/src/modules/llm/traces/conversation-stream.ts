/** Rebuilds the message a provider streamed from the archived events. */
import {
  geminiContent,
  parsedArguments,
  record,
  records,
  responsesItem,
  text,
  type ConversationMessage,
  type ConversationPart,
  type Json,
} from "./message-formats.ts";

/** Joins the pieces of streamed text or tool arguments under one index. */
class StreamedBlocks {
  readonly #blocks = new Map<
    string,
    {
      kind: "text" | "thinking" | "tool";
      text: string;
      id: string;
      name: string;
    }
  >();

  append(
    key: string,
    kind: "text" | "thinking" | "tool",
    piece: {
      readonly text?: string | null;
      readonly id?: string | null;
      readonly name?: string | null;
    },
  ): void {
    const block = this.#blocks.get(key) ?? { kind, text: "", id: "", name: "" };
    this.#blocks.set(key, {
      kind,
      text: block.text + (piece.text ?? ""),
      id: piece.id ?? block.id,
      name: piece.name ?? block.name,
    });
  }

  message(): ConversationMessage | null {
    const parts = [...this.#blocks.values()].map((block): ConversationPart =>
      block.kind === "tool"
        ? {
            kind: "tool_call",
            id: block.id === "" ? null : block.id,
            name: block.name === "" ? "tool" : block.name,
            input: block.text === "" ? {} : parsedArguments(block.text),
          }
        : { kind: block.kind, text: block.text },
    );
    return parts.length === 0 ? null : { role: "assistant", parts };
  }
}

function startAnthropicBlock(blocks: StreamedBlocks, event: Json): void {
  const start = record(event["content_block"]);
  if (start === null) return;
  const type = text(start["type"]) ?? "";
  const kind = type.endsWith("tool_use")
    ? "tool"
    : type === "thinking"
      ? "thinking"
      : "text";
  blocks.append(String(event["index"]), kind, {
    text: text(start["text"]) ?? text(start["thinking"]),
    id: text(start["id"]),
    name: text(start["name"]),
  });
}

function anthropicStream(events: readonly Json[]): ConversationMessage | null {
  const blocks = new StreamedBlocks();
  for (const event of events) {
    if (event["type"] === "content_block_start") {
      startAnthropicBlock(blocks, event);
    }
    const delta = record(event["delta"]);
    if (delta === null || event["type"] !== "content_block_delta") continue;
    const pieces = {
      text: text(delta["text"]),
      thinking: text(delta["thinking"]),
      tool: text(delta["partial_json"]),
    };
    for (const kind of ["text", "thinking", "tool"] as const) {
      const piece = pieces[kind];
      if (piece === null) continue;
      blocks.append(String(event["index"]), kind, { text: piece });
    }
  }
  return blocks.message();
}

function chatStream(events: readonly Json[]): ConversationMessage | null {
  const blocks = new StreamedBlocks();
  for (const event of events) {
    const delta = record(records(event["choices"])[0]?.["delta"]);
    if (delta === null) continue;
    const content = text(delta["content"]);
    if (content !== null && content !== "") {
      blocks.append("text", "text", { text: content });
    }
    for (const call of records(delta["tool_calls"])) {
      const target = record(call["function"]);
      blocks.append(`tool-${String(call["index"])}`, "tool", {
        text: text(target?.["arguments"]),
        id: text(call["id"]),
        name: text(target?.["name"]),
      });
    }
  }
  return blocks.message();
}

function responsesStream(events: readonly Json[]): ConversationMessage[] {
  const items = events
    .filter((event) => event["type"] === "response.output_item.done")
    .map((event) => record(event["item"]))
    .filter((item) => item !== null);
  return items.map((item) => responsesItem(item));
}

export function geminiCandidates(body: Json): ConversationMessage[] {
  const outer = record(body["response"]) ?? body;
  const content = record(records(outer["candidates"])[0]?.["content"]);
  return content === null ? [] : [geminiContent(content, "assistant")];
}

/** Streamed Gemini text arrives in many parts of the same kind. */
function joinParts(messages: readonly ConversationMessage[]) {
  const parts: ConversationPart[] = [];
  for (const part of messages.flatMap((message) => message.parts)) {
    const last = parts.at(-1);
    if (
      (part.kind === "text" || part.kind === "thinking") &&
      last?.kind === part.kind
    ) {
      parts[parts.length - 1] = { ...last, text: last.text + part.text };
    } else {
      parts.push(part);
    }
  }
  return parts.length === 0 ? [] : [{ role: "assistant", parts }];
}

export function streamMessages(events: readonly Json[]): ConversationMessage[] {
  if (
    events.some((event) => "candidates" in (record(event["response"]) ?? event))
  ) {
    return joinParts(events.flatMap((event) => geminiCandidates(event)));
  }
  if (events.some((event) => "choices" in event)) {
    return [chatStream(events) ?? []].flat();
  }
  if (
    events.some(
      (event) => text(event["type"])?.startsWith("response.") === true,
    )
  ) {
    return responsesStream(events);
  }
  return [anthropicStream(events) ?? []].flat();
}
