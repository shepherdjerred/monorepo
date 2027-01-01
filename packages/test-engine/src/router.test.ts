import { afterEach, describe, expect, it, vi } from "vitest";
import { SharedRead } from "./reads/shared-read.ts";
import { InMemoryTestEngineRepository } from "./store/repository-memory.ts";
import { appRouter } from "./router.ts";
import type { SlowestTestRow } from "./shared/ingest-schema.ts";

/** A repository whose slowest-tests read never answers. */
function createStuckRepository() {
  const repository = new InMemoryTestEngineRepository();
  const reads = new SharedRead<SlowestTestRow[]>();
  const stopped = vi.fn();
  const started = vi.fn();
  vi.spyOn(repository, "listSlowestTests").mockImplementation(
    (_params, signal?: AbortSignal) =>
      reads.run("stuck", signal, (shared) => {
        shared.addEventListener("abort", stopped);
        started();
        return Promise.withResolvers<SlowestTestRow[]>().promise;
      }),
  );
  return { repository, started, stopped };
}

describe("reads over stored executions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stops a read at the deadline and says the database was too slow", async () => {
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(deadline.signal);
    const { repository, started, stopped } = createStuckRepository();
    const answer = appRouter.createCaller({ repository }).tests.slowest({});
    const checked = expect(answer).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "The database took too long to answer, so the query was stopped.",
    });

    await vi.waitFor(() => {
      expect(started).toHaveBeenCalled();
    });
    deadline.abort();

    await checked;
    expect(stopped).toHaveBeenCalledOnce();
    // The server closes a silent connection after 120 seconds.
    expect(timeout.mock.calls[0]?.[0]).toBeLessThan(120_000);
  });

  it("reports a reader who left as a closed request", async () => {
    const reader = new AbortController();
    const { repository, started, stopped } = createStuckRepository();
    const answer = appRouter
      .createCaller({ repository }, { signal: reader.signal })
      .tests.slowest({});
    const checked = expect(answer).rejects.toMatchObject({
      code: "CLIENT_CLOSED_REQUEST",
    });

    await vi.waitFor(() => {
      expect(started).toHaveBeenCalled();
    });
    reader.abort();

    await checked;
    expect(stopped).toHaveBeenCalledOnce();
  });
});
