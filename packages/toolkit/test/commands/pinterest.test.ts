import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PinterestClient } from "@shepherdjerred/ops-clients/pinterest/client.ts";
import {
  makePinterestTestFetch,
  type RecordedPinterestCall,
} from "@shepherdjerred/ops-clients/test-support/pinterest-fetch.ts";
import { sanitizePinterestError } from "#commands/pinterest/client.ts";
import {
  pinterestBudgetCommand,
  pinterestOverviewCommand,
} from "#commands/pinterest/read.ts";
import { pinterestCampaignsMutateCommand } from "#commands/pinterest/write.ts";
import {
  pinterestApiCommand,
  pinterestPinCreateCommand,
} from "#commands/pinterest/write-assets.ts";
import { dispatchPinterestSubcommand } from "#handlers/pinterest/index.ts";

function makeClient(responses: readonly (() => Response)[]): {
  client: PinterestClient;
  calls: RecordedPinterestCall[];
} {
  const { fetchImpl, calls } = makePinterestTestFetch(responses);
  return {
    client: new PinterestClient({
      credentials: {
        mode: "refresh_token",
        clientId: "cid",
        clientSecret: "super-secret-value",
        refreshToken: "refresh-secret-value",
      },
      fetchImpl,
    }),
    calls,
  };
}

function makeBudgetResponses(): readonly (() => Response)[] {
  return [
    () => Response.json({ access_token: "pina_tok", expires_in: 3600 }),
    () =>
      Response.json({
        items: [
          {
            id: "c1",
            name: "Storm Leads",
            status: "ACTIVE",
            daily_spend_cap: 6_000_000,
          },
          {
            id: "c2",
            name: "New Test",
            status: "PAUSED",
            daily_spend_cap: 5_000_000,
          },
        ],
      }),
    () => Response.json({ items: [] }),
  ];
}

function captureConsole(): {
  readonly lines: string[];
  readonly restore: () => void;
} {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((value: unknown) => {
    lines.push(String(value));
  });
  return {
    lines,
    restore: () => {
      spy.mockRestore();
    },
  };
}

describe("toolkit pinterest commands", () => {
  const originalLog = console.log;
  afterEach(() => {
    console.log = originalLog;
  });

  it("prints help without resolving credentials", async () => {
    const out = captureConsole();
    await dispatchPinterestSubcommand("--help", []);
    const output = out.lines.join("\n");
    expect(output).toContain("toolkit pinterest");
    expect(output).toContain("$10/day");
    out.restore();
  });

  it("computes daily budget exposure via pinterestBudgetCommand", async () => {
    const { client } = makeClient([
      () => Response.json({ access_token: "pina_tok", expires_in: 3600 }),
      () =>
        Response.json({
          items: [
            {
              id: "c1",
              name: "Storm Leads",
              status: "ACTIVE",
              daily_spend_cap: 6_000_000,
            },
          ],
        }),
      () => Response.json({ items: [] }),
    ]);

    const out = captureConsole();
    await pinterestBudgetCommand({ client, accountId: "549768245877" });
    const output = out.lines.join("\n");
    expect(output).toContain("$6.00/day");
    expect(output).toContain("$10.00/day");
    expect(output).toContain("$4.00/day");
    out.restore();
  });

  it("blocks campaign mutations that exceed $10/day and allows dry-run inspection", async () => {
    const blocked = makeClient(makeBudgetResponses());
    await expect(
      pinterestCampaignsMutateCommand({
        client: blocked.client,
        accountId: "549768245877",
        action: "update",
        payloads: [{ id: "c2", status: "ACTIVE" }],
      }),
    ).rejects.toThrow(/\$11\.00\/day exceeds the \$10\.00\/day cap/);
    expect(blocked.calls.some((c) => c.method === "PATCH")).toBe(false);

    const dry = makeClient(makeBudgetResponses());
    const out = captureConsole();
    await pinterestCampaignsMutateCommand({
      client: dry.client,
      accountId: "549768245877",
      action: "update",
      payloads: [{ id: "c2", status: "ACTIVE" }],
      dryRun: true,
    });
    const output = out.lines.join("\n");
    expect(output).toContain("[DRY RUN]");
    expect(output).toContain("BLOCKED");
    expect(dry.calls.some((c) => c.method === "PATCH")).toBe(false);
    out.restore();
  });

  it("uploads local PNG pins via base64 in live mode", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "pinterest-pin-test-"));
    try {
      const pngPath = path.join(dir, "sample.png");
      await writeFile(pngPath, Buffer.from([137, 80, 78, 71]));
      const { client, calls } = makeClient([
        () => Response.json({ access_token: "pina_tok", expires_in: 3600 }),
        () =>
          Response.json({
            id: "pin-99",
            board_id: "board-1",
            title: "Simple SMP",
          }),
      ]);
      const out = captureConsole();
      await pinterestPinCreateCommand({
        client,
        boardId: "board-1",
        imagePath: pngPath,
        title: "Simple SMP",
        link: "https://public.ts-mc.net/the-storm/",
      });
      expect(calls[1]?.method).toBe("POST");
      expect(calls[1]?.body).toContain('"source_type":"image_base64"');
      expect(calls[1]?.body).toContain('"content_type":"image/png"');
      out.restore();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("renders JSON overview and redacts env secrets on errors", async () => {
    const { client } = makeClient([
      () => Response.json({ access_token: "pina_tok", expires_in: 3600 }),
      () =>
        Response.json({
          id: "549768245877",
          name: "The Storm",
          currency: "USD",
        }),
      () => Response.json({ items: [] }),
      () => Response.json({ items: [] }),
      () => Response.json({ items: [] }),
      () => Response.json({ items: [] }),
      () => Response.json([]),
    ]);
    const out = captureConsole();
    await pinterestOverviewCommand({
      client,
      accountId: "549768245877",
      since: "7d",
      json: true,
    });
    const parsed: unknown = JSON.parse(out.lines[0] ?? "");
    expect(parsed).toMatchObject({
      account: { id: "549768245877" },
      adCount: 0,
    });
    out.restore();

    const safe = sanitizePinterestError(
      new Error("Bearer pina_live_secret_token failed"),
    );
    expect(safe).not.toContain("pina_live_secret_token");
  });

  it("enforces the $10/day budget guard on raw pinterest api campaign mutations", async () => {
    const blocked = makeClient(makeBudgetResponses());
    await expect(
      pinterestApiCommand({
        client: blocked.client,
        accountId: "549768245877",
        method: "PATCH",
        apiPath: "/ad_accounts/549768245877/campaigns",
        body: [{ id: "c2", status: "ACTIVE" }],
      }),
    ).rejects.toThrow(/\$11\.00\/day exceeds the \$10\.00\/day cap/);
    expect(blocked.calls.some((c) => c.method === "PATCH")).toBe(false);
  });
});
