import { z } from "zod";
import { TRPCClientError } from "@trpc/client";
import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import type { Delivery } from "#infrastructure/delivery.ts";
import { createApp } from "#server/app.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";
import type { Principal } from "#shared/contract.ts";
import { testExecutor, testOperator, testPublisher } from "#testing/seed.ts";

export type TestTrpcApp = ReturnType<typeof createApp>;

export const TRPC_TEST_TOKENS = {
  admin: "trpc-admin-credential-32-characters-01",
  executor: "trpc-executor-credential-32-chars-002",
  publisher: "trpc-publisher-credential-32-char-003",
  publishOnly: "trpc-publish-only-credential-32-ch-04",
  readonly: "trpc-readonly-credential-32-chars-005",
  deployer: "trpc-deployer-credential-32-chars-006",
};

export const ADMIN_PRINCIPAL: Principal = {
  id: "trpc-admin",
  kind: "machine",
  scopes: ["read", "admin"],
};
const DEPLOYER_PRINCIPAL: Principal = {
  id: "trpc-deployer",
  kind: "machine",
  scopes: ["read", "deploy"],
};
const PUBLISH_ONLY: Principal = {
  id: "ci-publish-only",
  kind: "machine",
  scopes: ["publish"],
};
const READONLY: Principal = {
  id: "viewer-readonly",
  kind: "machine",
  scopes: ["read"],
};

const RefusalSchema = z.object({
  httpStatus: z.number(),
  deliveryCode: z.string().nullable(),
});

export const bearerHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
});
export const humanIngressHeaders = {
  "tailscale-user-login": testOperator.id,
  origin: "http://delivery.test",
};

export function createTestTrpcClient(
  app: TestTrpcApp,
  headers: Record<string, string>,
) {
  return createConsoleClient<AppRouter>({
    url: "http://delivery.test",
    fetch: async (input, init) => {
      const sent = new Headers(init?.headers);
      for (const [key, value] of Object.entries(headers)) sent.set(key, value);
      return app.request(input, { ...init, headers: sent });
    },
  });
}

export async function expectTrpcRefusal(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    if (!(error instanceof TRPCClientError)) throw error;
    const data = RefusalSchema.parse(error.data);
    return {
      status: data.httpStatus,
      code: data.deliveryCode,
      message: error.message,
    };
  }
  throw new Error("Expected a tRPC refusal");
}

export function createFullTestTrpcApp(
  delivery: Delivery,
  writesEnabled: () => Promise<boolean>,
) {
  return createApp({
    delivery,
    sourceRevision: "a".repeat(40),
    ciOrigin: "https://woodpecker.sjer.red",
    ciRepositoryId: 1,
    qualifyBuild: () => Promise.resolve("verified" as const),
    verifyForumBundle: () => Promise.resolve(),
    peerAddress: () => "127.0.0.1",
    imageRefreshReady: () => true,
    imageRefresh: {
      sourcePolicy: "head",
      verifySource: () => Promise.resolve(),
      freeze: () =>
        Promise.resolve({
          sourcePipelineNumber: 1,
          runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`,
          originalArtifacts: [],
          targets: ["arcade"],
        }),
      verifyJob: () => Promise.resolve(),
      services: () => Promise.resolve(["arcade"]),
    },
    config: {
      publicOrigin: "http://delivery.test",
      operatorLogins: () => Promise.resolve([testOperator.id]),
      trustedProxyAddresses: () => Promise.resolve(["127.0.0.1"]),
      writesEnabled,
      enabledEnvironments: () => Promise.resolve([]),
      machineCredentials: [
        { token: TRPC_TEST_TOKENS.admin, principal: ADMIN_PRINCIPAL },
        { token: TRPC_TEST_TOKENS.executor, principal: testExecutor },
        { token: TRPC_TEST_TOKENS.publisher, principal: testPublisher },
        { token: TRPC_TEST_TOKENS.publishOnly, principal: PUBLISH_ONLY },
        { token: TRPC_TEST_TOKENS.readonly, principal: READONLY },
        { token: TRPC_TEST_TOKENS.deployer, principal: DEPLOYER_PRINCIPAL },
      ],
    },
  });
}
