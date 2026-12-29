/**
 * Reads an archived request and response as one conversation, whichever
 * provider format they are in: Anthropic Messages, OpenAI Chat Completions and
 * Responses, or Gemini. Streams are archived as their list of events.
 */
import { geminiCandidates, streamMessages } from "./conversation-stream.ts";
import {
  chatMessage,
  contentParts,
  geminiContent,
  record,
  records,
  responsesItem,
  text,
  textPart,
  type ConversationMessage,
} from "./message-formats.ts";

function systemMessage(value: unknown): ConversationMessage[] {
  const parts = contentParts(value);
  return parts.length === 0 ? [] : [{ role: "system", parts }];
}

/** The messages sent, oldest first; null when the format is not known. */
export function requestMessages(body: unknown): ConversationMessage[] | null {
  const outer = record(body);
  if (outer === null) return null;
  // Antigravity wraps the Gemini request.
  const request = record(outer["request"]) ?? outer;
  if (Array.isArray(request["messages"])) {
    return [
      ...systemMessage(request["system"]),
      ...records(request["messages"]).map((message) => chatMessage(message)),
    ];
  }
  if (Array.isArray(request["contents"])) {
    const system = record(request["systemInstruction"]);
    return [
      ...(system === null
        ? []
        : [{ ...geminiContent(system, "system"), role: "system" }]),
      ...records(request["contents"]).map((content) =>
        geminiContent(content, text(content["role"]) ?? "user"),
      ),
    ];
  }
  const { input } = request;
  if (typeof input === "string" || Array.isArray(input)) {
    return [
      ...systemMessage(request["instructions"]),
      ...(typeof input === "string"
        ? [{ role: "user", parts: textPart(input) }]
        : records(input).map((item) => responsesItem(item))),
    ];
  }
  return null;
}

/** The messages returned; null when the format is not known. */
export function responseMessages(body: unknown): ConversationMessage[] | null {
  if (Array.isArray(body)) {
    const found = streamMessages(records(body));
    return found.length === 0 ? null : found;
  }
  const response = record(body);
  if (response === null) return null;
  if (Array.isArray(response["events"])) {
    return responseMessages(response["events"]);
  }
  if (Array.isArray(response["choices"])) {
    return records(response["choices"]).flatMap((choice) => {
      const message = record(choice["message"]);
      return message === null ? [] : [chatMessage(message)];
    });
  }
  if (Array.isArray(response["output"])) {
    return records(response["output"]).map((item) => responsesItem(item));
  }
  if (Array.isArray(response["content"])) {
    return [chatMessage({ role: "assistant", ...response })];
  }
  const candidates = geminiCandidates(response);
  return candidates.length === 0 ? null : candidates;
}

/**
 * An agent resends its whole history each turn. The turn itself starts after
 * the last message the model wrote.
 */
export function splitTurn(messages: readonly ConversationMessage[]): {
  readonly earlier: readonly ConversationMessage[];
  readonly current: readonly ConversationMessage[];
} {
  const last = messages.findLastIndex(
    (message) => message.role === "assistant",
  );
  return {
    earlier: messages.slice(0, last + 1),
    current: messages.slice(last + 1),
  };
}

/** Names tool results, which carry only the id of the call they answer. */
export function toolNames(
  messages: readonly ConversationMessage[],
): ReadonlyMap<string, string> {
  return new Map(
    messages
      .flatMap((message) => message.parts)
      .flatMap((part) =>
        part.kind === "tool_call" && part.id !== null
          ? [[part.id, part.name] as const]
          : [],
      ),
  );
}
