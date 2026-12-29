/** One message or content block of each provider format, in one shape. */
import { z } from "zod";

export type ConversationPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "thinking"; readonly text: string }
  | {
      readonly kind: "tool_call";
      readonly id: string | null;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly kind: "tool_result";
      readonly id: string | null;
      readonly output: unknown;
    }
  /** Images, documents and anything newer than this reader. */
  | { readonly kind: "other"; readonly label: string; readonly value: unknown };

export type ConversationMessage = {
  readonly role: string;
  readonly parts: readonly ConversationPart[];
};

export type Json = Readonly<Record<string, unknown>>;
const JsonSchema = z.record(z.string(), z.unknown());

export function record(value: unknown): Json | null {
  return JsonSchema.safeParse(value).data ?? null;
}

export function records(value: unknown): readonly Json[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => record(item)).filter((item) => item !== null);
}

export function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Tool arguments arrive as JSON text from OpenAI; keep text that is not. */
export function parsedArguments(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function other(value: Json): ConversationPart {
  return { kind: "other", label: text(value["type"]) ?? "content", value };
}

export function textPart(value: unknown): ConversationPart[] {
  const found = text(value);
  return found === null || found === "" ? [] : [{ kind: "text", text: found }];
}

/** One content block of the Anthropic, Chat Completions or Responses formats. */
function blockPart(block: Json): ConversationPart[] {
  switch (block["type"]) {
    case "text":
    case "input_text":
    case "output_text":
      return textPart(block["text"]);
    case "refusal":
      return textPart(block["refusal"]);
    case "thinking":
      return [{ kind: "thinking", text: text(block["thinking"]) ?? "" }];
    case "tool_use":
    case "server_tool_use":
      return [
        {
          kind: "tool_call",
          id: text(block["id"]),
          name: text(block["name"]) ?? "tool",
          input: parsedArguments(block["input"]),
        },
      ];
    case "tool_result":
      return [
        {
          kind: "tool_result",
          id: text(block["tool_use_id"]),
          output: block["content"],
        },
      ];
    default:
      return [other(block)];
  }
}

export function contentParts(content: unknown): ConversationPart[] {
  return typeof content === "string"
    ? textPart(content)
    : records(content).flatMap((block) => blockPart(block));
}

function chatToolCalls(message: Json): ConversationPart[] {
  return records(message["tool_calls"]).map((call) => {
    const target = record(call["function"]);
    return {
      kind: "tool_call",
      id: text(call["id"]),
      name: text(target?.["name"]) ?? "tool",
      input: parsedArguments(target?.["arguments"]),
    };
  });
}

/** A message of the Anthropic or Chat Completions formats. */
export function chatMessage(message: Json): ConversationMessage {
  const role = text(message["role"]) ?? "unknown";
  if (role === "tool") {
    return {
      role,
      parts: [
        {
          kind: "tool_result",
          id: text(message["tool_call_id"]),
          output: message["content"],
        },
      ],
    };
  }
  return {
    role,
    parts: [...contentParts(message["content"]), ...chatToolCalls(message)],
  };
}

/** One input or output item of the Responses format. */
export function responsesItem(item: Json): ConversationMessage {
  switch (item["type"]) {
    case "function_call":
    case "custom_tool_call":
      return {
        role: "assistant",
        parts: [
          {
            kind: "tool_call",
            id: text(item["call_id"]) ?? text(item["id"]),
            name: text(item["name"]) ?? "tool",
            input: parsedArguments(item["arguments"] ?? item["input"]),
          },
        ],
      };
    case "function_call_output":
    case "custom_tool_call_output":
      return {
        role: "tool",
        parts: [
          {
            kind: "tool_result",
            id: text(item["call_id"]),
            output: item["output"],
          },
        ],
      };
    case "reasoning":
      return {
        role: "assistant",
        parts: [
          {
            kind: "thinking",
            text: records(item["summary"])
              .flatMap((part) => text(part["text"]) ?? [])
              .join("\n\n"),
          },
        ],
      };
    default:
      return "role" in item
        ? chatMessage(item)
        : { role: "assistant", parts: [other(item)] };
  }
}

function geminiPart(part: Json): ConversationPart[] {
  const call = record(part["functionCall"]);
  if (call !== null) {
    return [
      {
        kind: "tool_call",
        id: text(call["id"]) ?? text(call["name"]),
        name: text(call["name"]) ?? "tool",
        input: call["args"],
      },
    ];
  }
  const response = record(part["functionResponse"]);
  if (response !== null) {
    return [
      {
        kind: "tool_result",
        id: text(response["id"]) ?? text(response["name"]),
        output: response["response"],
      },
    ];
  }
  const found = text(part["text"]);
  if (found === null) return [other(part)];
  return part["thought"] === true
    ? [{ kind: "thinking", text: found }]
    : textPart(found);
}

export function geminiContent(
  content: Json,
  role: string,
): ConversationMessage {
  return {
    role: text(content["role"]) === "model" ? "assistant" : role,
    parts: records(content["parts"]).flatMap((part) => geminiPart(part)),
  };
}
