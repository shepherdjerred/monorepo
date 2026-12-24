import type { createAgentsServer } from "#server/app.ts";
import { TrpcResultSchema } from "#server/trpc-result.ts";

export const TEST_TOKENS = {
  hub: "hub-secret-token",
  device: "device-secret-token",
  service: "service-secret-token",
  scheduler: "scheduler-secret-token",
} as const;

type AgentsTestApp = ReturnType<typeof createAgentsServer>["app"];

export async function trpcQuery(
  app: AgentsTestApp,
  procedure: string,
  input?: unknown,
  token?: string,
) {
  const qs =
    input === undefined
      ? ""
      : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const headers = new Headers();
  if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);
  const response = await app.request(`/trpc/${procedure}${qs}`, { headers });
  const body = TrpcResultSchema.parse(await response.json());
  return {
    status: response.status,
    data: body.result?.data,
    error: body.error,
  };
}

export async function trpcMutate(
  app: AgentsTestApp,
  procedure: string,
  input: unknown,
  token?: string,
) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);
  const response = await app.request(`/trpc/${procedure}`, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
  });
  const body = TrpcResultSchema.parse(await response.json());
  return {
    status: response.status,
    data: body.result?.data,
    error: body.error,
  };
}
