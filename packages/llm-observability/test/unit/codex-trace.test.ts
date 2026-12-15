import { trace } from "@opentelemetry/api";
import { test, expect, beforeAll } from "vitest";
import { createCodexJsonlParser, type CodexEvent } from "#src/codex-jsonl.ts";
import { attachCodexTrace } from "#src/codex-trace.ts";
import { exporter } from "./otel-test-provider.ts";
import { Registry } from "prom-client";

// Real `codex exec --json` output captured 2026-07-04 (codex-cli 0.142.5).
let codexFixture = "";
beforeAll(async () => {
  codexFixture = await Bun.file(
    new URL("../fixtures/codex-exec.jsonl", import.meta.url),
  ).text();
});

test("parser accumulates usage totals from the real fixture", () => {
  const parser = createCodexJsonlParser();
  const events: CodexEvent[] = [];
  parser.subscribe((event) => events.push(event));
  parser.push(codexFixture);
  parser.finish();

  expect(events.map((e) => e.kind)).toEqual([
    "other", // thread.started
    "turn.started",
    "agent_message",
    "turn.completed",
  ]);
  expect(parser.total()).toEqual({
    inputTokens: 22_623,
    cachedInputTokens: 22_400,
    cacheWriteInputTokens: 0,
    outputTokens: 70,
    reasoningOutputTokens: 63,
  });
  expect(parser.turns()).toEqual([
    {
      inputTokens: 22_623,
      cachedInputTokens: 22_400,
      cacheWriteInputTokens: 0,
      outputTokens: 70,
      reasoningOutputTokens: 63,
    },
  ]);
});

test("parser handles chunked pushes across line boundaries", () => {
  const parser = createCodexJsonlParser();
  const events: CodexEvent[] = [];
  parser.subscribe((event) => events.push(event));
  const mid = Math.floor(codexFixture.length / 2);
  parser.push(codexFixture.slice(0, mid));
  parser.push(codexFixture.slice(mid));
  parser.finish();
  expect(events.filter((e) => e.kind === "turn.completed").length).toBe(1);
});

test("parser preserves cache-write usage for per-turn pricing", () => {
  const parser = createCodexJsonlParser();
  parser.push(
    `${JSON.stringify({
      type: "turn.completed",
      usage: {
        input_tokens: 100,
        cached_input_tokens: 25,
        cache_write_input_tokens: 10,
        output_tokens: 5,
        reasoning_output_tokens: 2,
      },
    })}\n`,
  );
  parser.finish();
  expect(parser.turns()).toEqual([
    {
      inputTokens: 100,
      cachedInputTokens: 25,
      cacheWriteInputTokens: 10,
      outputTokens: 5,
      reasoningOutputTokens: 2,
    },
  ]);
});

test("attachCodexTrace emits run + turn spans with gen_ai attributes", () => {
  exporter.reset();
  const parser = createCodexJsonlParser();
  const codexTrace = attachCodexTrace(parser, {
    service: "temporal",
    callSite: "agent-task",
    model: "gpt-5.2-codex",
    initialPrompt: "do the thing",
  });
  parser.push(codexFixture);
  parser.finish();
  codexTrace.end("success");

  const spans = exporter.getFinishedSpans();
  const names = spans.map((s) => s.name).toSorted();
  expect(names).toEqual(["codex.agent.run", "codex.agent.turn"]);

  const turn = spans.find((s) => s.name === "codex.agent.turn")!;
  expect(turn.attributes["gen_ai.system"]).toBe("codex_cli");
  expect(turn.attributes["gen_ai.request.model"]).toBe("gpt-5.2-codex");
  expect(turn.attributes["llm.service"]).toBe("temporal");
  expect(turn.attributes["llm.call_site"]).toBe("agent-task");
  expect(turn.attributes["gen_ai.usage.input_tokens"]).toBe(22_623);
  expect(turn.attributes["gen_ai.usage.cache_read_input_tokens"]).toBe(22_400);
  // Output folds reasoning tokens in (OpenAI bills reasoning as output).
  expect(turn.attributes["gen_ai.usage.output_tokens"]).toBe(70 + 63);
  expect(turn.attributes["gen_ai.usage.reasoning_tokens"]).toBe(63);
  expect(turn.attributes["gen_ai.input.messages"]).toBe("do the thing");
  expect(turn.attributes["gen_ai.output.messages"]).toBe(
    JSON.stringify(["pong"]),
  );

  const root = spans.find((s) => s.name === "codex.agent.run")!;
  expect(root.attributes["gen_ai.system"]).toBe("codex_cli");
  expect(root.attributes["llm.call_site"]).toBe("agent-task");
});

test("attachCodexTrace records standard native SDK metrics", async () => {
  const metricsRegister = new Registry();
  const parser = createCodexJsonlParser();
  const codexTrace = attachCodexTrace(parser, {
    service: "temporal",
    callSite: "agent-task",
    model: "gpt-5.6-luna",
    system: "codex_sdk",
    credentialKind: "openai-api-key",
    metricsRegister,
  });
  parser.push(codexFixture);
  parser.finish();
  codexTrace.end("success");

  const metrics = await metricsRegister.metrics();
  expect(metrics).toContain('provider="codex_sdk"');
  expect(metrics).toContain('model="gpt-5.6-luna"');
  expect(metrics).toContain('outcome="success"');
  expect(metrics).toContain('type="reasoning"');

  // Luna bills per token against the OpenAI API, so the catalog estimate is
  // recorded alongside the native SDK usage metrics.
  expect(metrics).toContain(
    'llm_cost_usd_total{service="temporal",workload="agent-task",provider="codex_sdk",model="gpt-5.6-luna",type="catalog"} 0.0006522',
  );
  expect(metrics).toContain(
    'llm_codex_catalog_cost_usd_total{service="temporal",workload="agent-task",model="gpt-5.6-luna",credential_kind="openai-api-key"} 0.0006522',
  );
});

test("attachCodexTrace runs SDK work beneath its repository-owned span", () => {
  exporter.reset();
  const parser = createCodexJsonlParser();
  const codexTrace = attachCodexTrace(parser, {
    service: "temporal",
    callSite: "agent-task",
    model: "gpt-5.6-luna",
    system: "codex_sdk",
  });
  const activeSpanId = codexTrace.run(
    () => trace.getActiveSpan()?.spanContext().spanId,
  );
  codexTrace.end("success");

  const root = exporter
    .getFinishedSpans()
    .find((span) => span.name === "codex.agent.run");
  expect(root).toBeDefined();
  expect(activeSpanId).toBe(root?.spanContext().spanId);
});

test("attachCodexTrace honors span prefix, root attrs, and tool events", () => {
  exporter.reset();
  const parser = createCodexJsonlParser();
  const codexTrace = attachCodexTrace(parser, {
    service: "discord-plays-pokemon",
    callSite: "goal-run",
    model: "gpt-5.2",
    spanPrefix: "pokemon.goal",
    toolAttributePrefix: "pokemon.tool",
    rootAttributes: { "pokemon.goal.id": "goal-42" },
  });

  const lines = [
    { type: "turn.started" },
    { type: "ExecCommandBegin", call_id: "c1", command: ["ls", "-la"] },
    { type: "ExecCommandEnd", call_id: "c1", exit_code: 0, stdout: "files" },
    {
      type: "turn.completed",
      usage: { input_tokens: 5, output_tokens: 2 },
    },
  ];
  parser.push(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  codexTrace.end("success");

  const spans = exporter.getFinishedSpans();
  const names = spans.map((s) => s.name).toSorted();
  expect(names).toEqual([
    "pokemon.goal.run",
    "pokemon.goal.tool",
    "pokemon.goal.turn",
  ]);

  const tool = spans.find((s) => s.name === "pokemon.goal.tool")!;
  expect(tool.attributes["pokemon.tool.command"]).toBe("ls -la");
  expect(tool.attributes["pokemon.tool.exit_code"]).toBe(0);
  expect(tool.attributes["pokemon.tool.stdout_snippet"]).toBe("files");
  expect(tool.attributes["gen_ai.tool.stdout"]).toBe("files");
  expect(tool.attributes["gen_ai.tool.stderr"]).toBe("");

  // Turn index keeps dpp's historical attribute name (prefix-derived).
  const turn = spans.find((s) => s.name === "pokemon.goal.turn")!;
  expect(turn.attributes["pokemon.goal.turn_index"]).toBe(1);

  const root = spans.find((s) => s.name === "pokemon.goal.run")!;
  expect(root.attributes["pokemon.goal.id"]).toBe("goal-42");
});

test("handles modern item-based command_execution events (codex 0.13x+)", () => {
  exporter.reset();
  const parser = createCodexJsonlParser();
  const codexTrace = attachCodexTrace(parser, {
    service: "discord-plays-pokemon",
    callSite: "goal-run",
    model: "gpt-5.6-luna",
    spanPrefix: "pokemon.goal",
    toolAttributePrefix: "pokemon.tool",
    rootAttributes: { "pokemon.goal.id": "goal-99" },
  });

  // Real shape emitted by `codex exec --json`: item.started / item.completed
  // wrapping a command_execution item, output in aggregated_output.
  const lines = [
    { type: "turn.started" },
    {
      type: "item.started",
      item: { id: "item_3", type: "command_execution", command: "ls -la" },
    },
    {
      type: "item.completed",
      item: {
        id: "item_3",
        type: "command_execution",
        command: "ls -la",
        aggregated_output: "total 0\nfile.txt",
        exit_code: 0,
        status: "completed",
      },
    },
    { type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } },
  ];
  parser.push(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  codexTrace.end("success");

  const spans = exporter.getFinishedSpans();
  const tool = spans.find((s) => s.name === "pokemon.goal.tool");
  expect(tool).toBeDefined();
  expect(tool!.attributes["pokemon.tool.command"]).toBe("ls -la");
  expect(tool!.attributes["pokemon.tool.exit_code"]).toBe(0);
  expect(tool!.attributes["pokemon.tool.stdout_snippet"]).toBe(
    "total 0\nfile.txt",
  );
  expect(tool!.attributes["gen_ai.tool.stdout"]).toBe("total 0\nfile.txt");

  // Finding #3: identity + correlation attrs must live on the tool span itself
  // (OTel does not inherit them), so archived tool bodies stay attributable.
  expect(tool!.attributes["gen_ai.system"]).toBe("codex_cli");
  expect(tool!.attributes["gen_ai.request.model"]).toBe("gpt-5.6-luna");
  expect(tool!.attributes["llm.service"]).toBe("discord-plays-pokemon");
  expect(tool!.attributes["llm.call_site"]).toBe("goal-run");
  expect(tool!.attributes["pokemon.goal.id"]).toBe("goal-99");
});

test("redacts credentials from tool command, stdout, and stderr", () => {
  exporter.reset();
  // Composed from fragments so the literal doesn't trip the no-secrets rule.
  const apiKey = ["sk", "proj", "aaa", "bbb", "ccc"].join("-");
  Bun.env["OPENAI_API_KEY"] = apiKey;
  const parser = createCodexJsonlParser();
  const codexTrace = attachCodexTrace(parser, {
    service: "discord-plays-pokemon",
    callSite: "goal-run",
    model: "gpt-5.6-luna",
    spanPrefix: "pokemon.goal",
    toolAttributePrefix: "pokemon.tool",
  });

  const tokenValue = ["abcd", "ef01", "2345", "6789"].join("");
  const command = `pokemonctl --token=${tokenValue} status`;
  const lines = [
    { type: "turn.started" },
    {
      type: "item.started",
      item: { id: "item_1", type: "command_execution", command },
    },
    {
      type: "item.completed",
      item: {
        id: "item_1",
        type: "command_execution",
        command,
        aggregated_output: `OPENAI_API_KEY=${apiKey}\nAuthorization: Bearer live-tok-999`,
        exit_code: 0,
        status: "completed",
      },
    },
  ];
  parser.push(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  codexTrace.end("success");
  delete Bun.env["OPENAI_API_KEY"];

  const tool = exporter
    .getFinishedSpans()
    .find((s) => s.name === "pokemon.goal.tool")!;
  const toolCommand = String(tool.attributes["pokemon.tool.command"]);
  const stdout = String(tool.attributes["gen_ai.tool.stdout"]);
  expect(toolCommand).toContain("--token=[REDACTED]");
  expect(toolCommand).not.toContain(tokenValue);
  expect(stdout).not.toContain(apiKey);
  expect(stdout).toContain("[REDACTED]");
  expect(stdout).toContain("Bearer [REDACTED]");
});

test("end() is idempotent and closes dangling turn/tool spans", () => {
  exporter.reset();
  const parser = createCodexJsonlParser();
  const codexTrace = attachCodexTrace(parser, {
    service: "temporal",
    callSite: "agent-task",
    model: "gpt-5.2-codex",
  });
  // Turn starts, tool opens, then codex dies — no completion events.
  parser.push(
    `${JSON.stringify({ type: "turn.started" })}\n${JSON.stringify({
      type: "ExecCommandBegin",
      call_id: "c9",
      command: "sleep 999",
    })}\n`,
  );
  codexTrace.end("success");
  codexTrace.end("success");

  const spans = exporter.getFinishedSpans();
  // run + dangling turn + dangling tool, each ended exactly once.
  expect(spans.length).toBe(3);
});
