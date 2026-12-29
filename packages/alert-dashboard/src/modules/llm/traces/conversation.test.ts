import { describe, expect, it } from "vitest";

import {
  requestMessages,
  responseMessages,
  splitTurn,
  toolNames,
} from "./conversation.ts";
import type { ConversationMessage } from "./message-formats.ts";

function message(role: string): ConversationMessage {
  return { role, parts: [] };
}

describe("requestMessages", () => {
  it("reads Anthropic blocks and the separate system prompt", () => {
    expect(
      requestMessages({
        system: "Be brief.",
        messages: [
          { role: "user", content: "Why?" },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Look first." },
              {
                type: "tool_use",
                id: "t1",
                name: "read",
                input: { path: "a" },
              },
            ],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "t1", content: "ok" },
            ],
          },
        ],
      }),
    ).toEqual([
      { role: "system", parts: [{ kind: "text", text: "Be brief." }] },
      { role: "user", parts: [{ kind: "text", text: "Why?" }] },
      {
        role: "assistant",
        parts: [
          { kind: "thinking", text: "Look first." },
          { kind: "tool_call", id: "t1", name: "read", input: { path: "a" } },
        ],
      },
      {
        role: "user",
        parts: [{ kind: "tool_result", id: "t1", output: "ok" }],
      },
    ]);
  });

  it("reads Chat Completions tool calls and keeps arguments that are not JSON", () => {
    const messages = requestMessages({
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", function: { name: "run", arguments: '{"n":1}' } },
            { id: "c2", function: { name: "run", arguments: "{cut" } },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: "done" },
      ],
    });
    expect(messages?.[0]?.parts).toEqual([
      { kind: "tool_call", id: "c1", name: "run", input: { n: 1 } },
      { kind: "tool_call", id: "c2", name: "run", input: "{cut" },
    ]);
    expect(toolNames(messages ?? []).get("c1")).toBe("run");
  });

  it("reads Responses input and Gemini contents wrapped by Antigravity", () => {
    expect(
      requestMessages({
        instructions: "Rules",
        input: [
          { type: "function_call", call_id: "f1", name: "ls", arguments: "{}" },
          { type: "function_call_output", call_id: "f1", output: "a.ts" },
        ],
      })?.map(({ role }) => role),
    ).toEqual(["system", "assistant", "tool"]);
    expect(
      requestMessages({
        request: { contents: [{ role: "model", parts: [{ text: "Hi" }] }] },
      }),
    ).toEqual([{ role: "assistant", parts: [{ kind: "text", text: "Hi" }] }]);
  });

  it("does not guess at a body it does not know", () => {
    expect(requestMessages({ prompt: "legacy" })).toBeNull();
    expect(requestMessages("text")).toBeNull();
  });

  it("keeps content newer than this reader visible", () => {
    const image = { type: "image", source: {} };
    expect(
      requestMessages({ messages: [{ role: "user", content: [image] }] }),
    ).toEqual([
      {
        role: "user",
        parts: [{ kind: "other", label: "image", value: image }],
      },
    ]);
  });
});

describe("responseMessages", () => {
  it("joins an Anthropic stream, however it was archived", () => {
    const events = [
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      { type: "content_block_delta", index: 0, delta: { text: "On " } },
      { type: "content_block_delta", index: 0, delta: { text: "it." } },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "t1", name: "grep" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { partial_json: '{"q":' },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { partial_json: '"x"}' },
      },
    ];
    const expected = [
      {
        role: "assistant",
        parts: [
          { kind: "text", text: "On it." },
          { kind: "tool_call", id: "t1", name: "grep", input: { q: "x" } },
        ],
      },
    ];
    expect(responseMessages(events)).toEqual(expected);
    expect(responseMessages({ sse: true, events })).toEqual(expected);
  });

  it("joins Chat Completions, Responses and Gemini streams", () => {
    expect(
      responseMessages([
        { choices: [{ delta: { content: "a" } }] },
        { choices: [{ delta: { content: "b" } }] },
      ]),
    ).toEqual([{ role: "assistant", parts: [{ kind: "text", text: "ab" }] }]);
    expect(
      responseMessages([
        { type: "response.created" },
        {
          type: "response.output_item.done",
          item: {
            role: "assistant",
            content: [{ type: "output_text", text: "hi" }],
          },
        },
      ]),
    ).toEqual([{ role: "assistant", parts: [{ kind: "text", text: "hi" }] }]);
    expect(
      responseMessages([
        {
          candidates: [{ content: { role: "model", parts: [{ text: "x" }] } }],
        },
        {
          candidates: [{ content: { role: "model", parts: [{ text: "y" }] } }],
        },
      ]),
    ).toEqual([{ role: "assistant", parts: [{ kind: "text", text: "xy" }] }]);
  });

  it("returns null for an unknown or empty body", () => {
    expect(responseMessages({ error: "overloaded" })).toBeNull();
    expect(responseMessages([])).toBeNull();
  });
});

describe("splitTurn", () => {
  it("starts the turn after the last message the model wrote", () => {
    const { earlier, current } = splitTurn(
      ["system", "user", "assistant", "tool"].map((role) => message(role)),
    );
    expect(earlier).toHaveLength(3);
    expect(current).toEqual([message("tool")]);
  });
});
