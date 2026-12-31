import { z } from "zod";

const ErrorSchema = z.object({ error: z.object({ message: z.string() }) });

export type FinanceApi = {
  readonly baseUrl: string;
  readonly fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
};

/** Calls one Finance procedure: a query without input, a mutation with it. */
export async function callFinance<T>(
  api: FinanceApi,
  schema: z.ZodType<T>,
  procedure: string,
  input?: Readonly<Record<string, string>>,
): Promise<T> {
  const response = await api.fetchFn(
    `${api.baseUrl}/trpc/${procedure}`,
    input === undefined
      ? { headers: { accept: "application/json" } }
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
  );
  const body: unknown = await response.json();
  if (!response.ok) {
    const failure = ErrorSchema.safeParse(body);
    throw new Error(
      `Finance refused ${procedure} (HTTP ${String(response.status)}): ${failure.success ? failure.data.error.message : "no message"}`,
    );
  }
  return z.object({ result: z.object({ data: schema }) }).parse(body).result
    .data;
}
