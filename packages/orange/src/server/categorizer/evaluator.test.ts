import { expect, test } from "vitest";
import { createGatewayEvaluator, EvaluationError } from "./evaluator.ts";

const PREDICATES = [
  { hash: "hash-ai", promptText: "About AI" },
  { hash: "hash-db", promptText: "About databases" },
];

function evaluatorReturning(respond: (request: Request) => Response) {
  const requests: Request[] = [];
  const fetchImpl = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      return Promise.resolve(respond(request));
    },
    { preconnect: (): void => undefined },
  );
  return {
    requests,
    evaluate: createGatewayEvaluator({
      gateway: {
        url: "http://llm-gateway.test:7480",
        apiKey: "gw_test",
        caller: "orange",
      },
      fetch: fetchImpl,
    }),
  };
}

test("asks every predicate in one gateway call and prices the usage", async () => {
  const { evaluate, requests } = evaluatorReturning(() =>
    Response.json({
      id: "dec_1",
      model: "gpt-6-luna",
      answers: [
        { type: "predicate", name: "hash-ai", probability: 0.91 },
        { type: "refusal", name: "hash-db" },
      ],
      usage: { input_tokens: 1_000_000, output_tokens: 0, total_tokens: 1e6 },
    }),
  );
  const result = await evaluate({ content: "story", predicates: PREDICATES });

  expect([...result.probabilities]).toEqual([
    ["hash-ai", 0.91],
    ["hash-db", 0],
  ]);
  expect(result.usage.costUsd).toBeGreaterThan(0);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe(
    "http://llm-gateway.test:7480/openai/v1/decisions",
  );
  expect(requests[0]?.headers.get("x-llm-caller")).toBe("orange");
});

test("marks a 429 as throttled", async () => {
  const { evaluate } = evaluatorReturning(
    () => new Response("{}", { status: 429 }),
  );
  await expect(
    evaluate({ content: "story", predicates: PREDICATES }),
  ).rejects.toMatchObject({ throttled: true, name: EvaluationError.name });
});
