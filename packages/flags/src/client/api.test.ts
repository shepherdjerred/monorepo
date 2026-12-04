import { afterEach, expect, test, vi } from "vitest";
import { createFlagsData } from "./api.ts";
import { refuse, stubFlagsApi } from "./flags-api.test-support.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a refused refresh discards cached flag data until a new success", async () => {
  const answers: (() => unknown)[] = [
    () => ({ revision: 1 }),
    () => refuse("INTERNAL_SERVER_ERROR", "Temporary failure"),
    () => refuse("FORBIDDEN", "operator identity is not authorized"),
    () => refuse("INTERNAL_SERVER_ERROR", "Retry failed"),
    () => ({ revision: 2 }),
  ];
  stubFlagsApi(() => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error("no answer left");
    return answer();
  });
  const { queryClient, trpcClient } = createFlagsData();
  const queryKey = ["flags-test"];
  const read = () =>
    queryClient.query({
      queryKey,
      queryFn: () =>
        trpcClient.deployments.get.query({ deployment: "scout/prod" }),
      staleTime: 0,
    });

  await expect(read()).resolves.toEqual({ revision: 1 });
  await expect(read()).rejects.toThrow("Temporary failure");
  expect(queryClient.getQueryData(queryKey)).toEqual({ revision: 1 });
  await expect(read()).rejects.toThrow("operator identity is not authorized");
  await expect(read()).rejects.toThrow("Retry failed");
  expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  await expect(read()).resolves.toEqual({ revision: 2 });
});
