import { vi } from "vitest";
import { z } from "zod";

const RpcBatchSchema = z.object({ "0": z.record(z.string(), z.unknown()) });

export function stubSupportAdapter(
  respond: (
    procedure: string,
    input: Record<string, unknown>,
    request: Request,
  ) => unknown,
): void {
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const request =
        input instanceof Request
          ? new Request(input, init)
          : new Request(url.href, init);
      const body =
        request.method === "POST"
          ? await request.json()
          : JSON.parse(url.searchParams.get("input") ?? "{}");
      const procedure = url.pathname.split("/").at(-1) ?? "";
      const data = respond(procedure, RpcBatchSchema.parse(body)["0"], request);
      return Response.json([{ result: { data } }]);
    },
  );
}
