import { describe, expect, it, vi } from "vitest";
import {
  runAntispamMaintenanceWithDeps,
  runAntispamReconcileWithDeps,
  runAntispamShadowBackfillWithDeps,
  type AntispamHttpFetcher,
} from "./antispam.ts";

describe("antispam internal HTTP activities", () => {
  it("POSTs to /internal/reconcile on the default cluster URL", async () => {
    const fetchMock = vi
      .fn<AntispamHttpFetcher>()
      .mockResolvedValue(Response.json({ status: "ok", processed: 3 }));

    const result = await runAntispamReconcileWithDeps({ fetchImpl: fetchMock });

    expect(result).toEqual({ status: "ok", processed: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(
      "http://antispam.antispam.svc.cluster.local:7470/internal/reconcile",
    );
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe("{}");
  });

  it("POSTs to /internal/maintenance using a custom baseUrl", async () => {
    const fetchMock = vi
      .fn<AntispamHttpFetcher>()
      .mockResolvedValue(Response.json({ status: "ok", pruned: 12 }));

    const result = await runAntispamMaintenanceWithDeps({
      baseUrl: "http://localhost:7470/",
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({ status: "ok", pruned: 12 });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://localhost:7470/internal/maintenance");
    expect(init?.method).toBe("POST");
  });

  it("POSTs backfill parameters to /internal/backfill", async () => {
    const fetchMock = vi
      .fn<AntispamHttpFetcher>()
      .mockResolvedValue(Response.json({ status: "ok", scanned: 25 }));

    const result = await runAntispamShadowBackfillWithDeps(
      { limit: 25, mailbox: "INBOX" },
      { baseUrl: "http://antispam.test:7470", fetchImpl: fetchMock },
    );

    expect(result).toEqual({ status: "ok", scanned: 25 });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://antispam.test:7470/internal/backfill");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ limit: 25, mailbox: "INBOX" }));
  });

  it("throws an informative error on non-2xx responses", async () => {
    const fetchMock = vi
      .fn<AntispamHttpFetcher>()
      .mockResolvedValue(new Response("upstream unavailable", { status: 503 }));

    await expect(
      runAntispamReconcileWithDeps({ fetchImpl: fetchMock }),
    ).rejects.toThrow(
      "antispam /internal/reconcile returned HTTP 503: upstream unavailable",
    );
  });
});
