import { TRPCClientError } from "@trpc/client";
import { describe, expect, test } from "vitest";
import { trpcErrorCode, trpcErrorMessage } from "./trpc.ts";

function failure(message: string, data: unknown): TRPCClientError<never> {
  const error = new TRPCClientError<never>(message);
  Reflect.set(error, "data", data);
  return error;
}

describe("tRPC error helpers", () => {
  test("read the code and prefer the server's Zod issues to its message", () => {
    const refused = failure('[{"code":"too_big"}]', {
      code: "BAD_REQUEST",
      zodError: {
        formErrors: [],
        fieldErrors: { name: ["Too long."], slug: ["Invalid slug."] },
      },
    });
    expect(trpcErrorCode(refused)).toBe("BAD_REQUEST");
    expect(trpcErrorMessage(refused, "Unable to save")).toBe(
      "Too long. Invalid slug.",
    );

    const conflict = failure("Issue revision conflict.", {
      code: "CONFLICT",
      zodError: null,
    });
    expect(trpcErrorCode(conflict)).toBe("CONFLICT");
    expect(trpcErrorMessage(conflict, "Unable to save")).toBe(
      "Issue revision conflict.",
    );
  });

  test("fall back for errors that are not tRPC's", () => {
    expect(trpcErrorCode(new Error("boom"))).toBeUndefined();
    expect(trpcErrorMessage(new Error("boom"), "Unable to save")).toBe("boom");
    expect(trpcErrorMessage("nope", "Unable to save")).toBe("Unable to save");
  });
});
