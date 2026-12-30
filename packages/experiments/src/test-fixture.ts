import { expect } from "vitest";
import { z } from "zod";
import {
  createInternalExperimentServer,
  createPublicExperimentServer,
  EXPERIMENTS_TRPC_PATH,
} from "./app.ts";
import {
  EXPERIMENTS_API_PATH,
  ExperimentSchema,
  type Experiment,
} from "./contract.ts";
import { createMemoryExperimentStore } from "./store.ts";

const TEST_OPERATOR = "local-operator";
const TEST_MACHINE_HEADERS = {
  authorization: "Bearer toolkit-test",
  "content-type": "application/json",
};

const TrpcBatchSchema = z.array(
  z.object({
    result: z.object({ data: z.unknown() }).optional(),
    error: z
      .object({
        message: z.string(),
        data: z.object({ code: z.string(), httpStatus: z.number() }),
      })
      .optional(),
  }),
);

type TrpcBatchEnvelope = z.infer<typeof TrpcBatchSchema>[number];

async function parseTrpcBatchEnvelope(
  response: Response,
): Promise<TrpcBatchEnvelope | undefined> {
  const [envelope] = TrpcBatchSchema.parse(await response.json());
  return envelope;
}

function createExperimentTestFixture(initialNow = "2026-01-01T00:00:00.000Z") {
  const store = createMemoryExperimentStore();
  let now = new Date(initialNow);
  const opts = { store, now: () => now };
  const pub = createPublicExperimentServer({
    ...opts,
    verifyOperator: () =>
      Promise.resolve({ status: 401, error: "Untrusted peer" }),
    machineToken: "toolkit-test",
  });
  const priv = createInternalExperimentServer({
    ...opts,
    operatorLogins: [TEST_OPERATOR],
    hubToken: "hub-test",
  });

  const post = (path: string, body: unknown) =>
    pub.app.request(`${EXPERIMENTS_API_PATH}${path}`, {
      method: "POST",
      headers: TEST_MACHINE_HEADERS,
      body: JSON.stringify(body),
    });

  const cmd = async (
    path: string,
    body: Record<string, unknown>,
    expected = 200,
  ): Promise<Experiment> => {
    const res = await post(path, { requestId: crypto.randomUUID(), ...body });
    expect(res.status).toBe(expected);
    return ExperimentSchema.parse(await res.json());
  };

  const trpc = async (procedure: string, input: unknown) => {
    const res = await pub.app.request(
      `${EXPERIMENTS_TRPC_PATH}/experiments.${procedure}?batch=1`,
      {
        method: "POST",
        headers: TEST_MACHINE_HEADERS,
        body: JSON.stringify({ 0: input }),
      },
    );
    return {
      status: res.status,
      envelope: await parseTrpcBatchEnvelope(res),
    };
  };

  return {
    store,
    pub: pub.app,
    priv: priv.app,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    advanceMs: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    post,
    cmd,
    trpc,
  };
}

export const ExperimentTestFixture = {
  operator: TEST_OPERATOR,
  headers: TEST_MACHINE_HEADERS,
  parseTrpcBatchEnvelope,
  create: createExperimentTestFixture,
};
