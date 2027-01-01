import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { runImportDocsCommand } from "#commands/finance/import-docs.ts";
import { newWorkbook } from "@shepherdjerred/artifacts/workbook";
import { exportWorkbook } from "@shepherdjerred/artifacts/workbook-io";

const RequestSchema = z.object({
  kind: z.string(),
  title: z.string(),
  dryRun: z.boolean(),
  sizeBytes: z.number(),
  content: z.unknown(),
});

/** A one-page PDF with two runs on one line and one below them. */
function samplePdf(): string {
  const stream =
    "BT /F1 10 Tf 40 700 Td (Total) Tj 200 1 Td (12.50) Tj -200 -21 Td (Below) Tj ET";
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${String(stream.length)}>>stream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  const body = objects
    .map((object, index) => `${String(index + 1)} 0 obj${object}endobj\n`)
    .join("");
  return `%PDF-1.4\n${body}trailer<</Root 1 0 R/Size 6>>\n%%EOF`;
}

const folders: string[] = [];

async function vault(files: Readonly<Record<string, string>>) {
  const dir = await mkdtemp(path.join(tmpdir(), "import-docs-"));
  folders.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await Bun.write(path.join(dir, name), content);
  }
  return dir;
}

function harness(
  reply: (title: string) => unknown = () => ({
    status: "imported",
    recordCount: 2,
  }),
) {
  const lines: string[] = [];
  const sent: z.infer<typeof RequestSchema>[] = [];
  const urls: string[] = [];
  return {
    lines,
    sent,
    urls,
    deps: {
      baseUrl: "https://finance.example.test",
      out: (line: string) => lines.push(line),
      fetchFn: (url: string, init: RequestInit) => {
        urls.push(url);
        const body: unknown = JSON.parse(z.string().parse(init.body));
        const request = RequestSchema.parse(body);
        sent.push(request);
        return Promise.resolve(
          Response.json({ result: { data: reply(request.title) } }),
        );
      },
    },
  };
}

afterEach(async () => {
  for (const dir of folders.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("toolkit finance import-docs", () => {
  test("transmits just the award sheet and as-of date", async () => {
    const dir = await vault({ "Equity/awards.xlsx": "" });
    const sample = newWorkbook("Restricted Stock Units");
    const notice = newWorkbook("Disclaimer").sheets[0]!;
    notice.cells.push({
      row: 1,
      column: 1,
      input: "Private account as of 01/03/2030",
    });
    sample.sheets.push(notice);
    sample.sheets[0]!.cells.push({ row: 1, column: 2, input: "Symbol" });
    await Bun.write(
      path.join(dir, "Equity/awards.xlsx"),
      await exportWorkbook(sample, "xlsx"),
    );
    const { deps, sent } = harness();
    expect(await runImportDocsCommand([dir, "--dry-run"], deps)).toBe(true);
    expect(sent[0]).toMatchObject({
      kind: "schwab-equity",
      dryRun: true,
      content: { format: "awards", asOf: "2030-01-03" },
    });
    expect(JSON.stringify(sent)).toContain("Symbol");
    expect(JSON.stringify(sent)).not.toContain("Private account");
  });
  test.each([
    ["--url", "https://other.example.test/"],
    ["--url=https://other.example.test"],
  ])("sends to the server named by %s", async (...option) => {
    const dir = await vault({ "Venmo/statement.csv": "a,b" });
    const { deps, urls } = harness();
    await runImportDocsCommand([dir, ...option], deps);
    expect(urls).toEqual(["https://other.example.test/trpc/documents.import"]);
  });

  test("takes the kind from the folder and keeps text positions", async () => {
    const dir = await vault({
      "USAA/bill.pdf": samplePdf(),
      "Venmo/statement.csv": "a,b",
      "Payroll/payslips.json": "{}",
      "Taxes/return.pdf": "ignored",
      "Venmo/.DS_Store": "ignored",
    });
    const { deps, lines, sent } = harness();
    expect(await runImportDocsCommand([dir, "--dry-run"], deps)).toBe(true);

    const bill = sent.find((request) => request.kind === "usaa");
    expect(bill).toMatchObject({
      title: "bill.pdf",
      dryRun: true,
      sizeBytes: samplePdf().length,
      content: {
        format: "pdf",
        pages: [
          [
            [
              [40, expect.any(Number), "Total"],
              [240, expect.any(Number), "12.50"],
            ],
            [[40, expect.any(Number), "Below"]],
          ],
        ],
      },
    });
    expect(sent).toHaveLength(2);
    expect(lines.join("\n")).toContain("ignored payslips.json");
    expect(lines.join("\n")).toContain("No importer for: Taxes");
  });

  test("lists each failure and reports the run as incomplete", async () => {
    const dir = await vault({
      "Costco/a.txt": "a",
      "Costco/broken.pdf": "not a pdf",
      "Costco/odd.json": "{}",
      "Costco/orders.json": "{}",
    });
    const { deps, lines } = harness((title) =>
      title === "odd.json"
        ? {
            status: "failed",
            error: { code: "unrecognized_layout", message: "Not a file" },
          }
        : { status: "imported", recordCount: 2 },
    );
    expect(await runImportDocsCommand([dir], deps)).toBe(false);
    expect(lines[0]).toMatch(/costco +4 files +2 records +1 new +3 failed/u);
    expect(lines[1]).toContain("a.txt: Expected a PDF");
    expect(lines[2]).toMatch(/broken\.pdf: .*\(unreadable_file\)/u);
    expect(lines[3]).toBe("failed  odd.json: Not a file (unrecognized_layout)");
  });

  test("--kind picks one folder, or names the files in any folder", async () => {
    const dir = await vault({
      "Venmo/a.csv": "a",
      "USAA/b.csv": "b",
      "Downloads/c.csv": "c",
    });
    const { deps, sent } = harness();
    await runImportDocsCommand([dir, "--kind", "venmo"], deps);
    await runImportDocsCommand(
      [path.join(dir, "Downloads"), "--kind", "usaa"],
      deps,
    );
    expect(sent.map(({ kind, title }) => `${kind} ${title}`)).toEqual([
      "venmo a.csv",
      "usaa c.csv",
    ]);
    await expect(
      runImportDocsCommand([dir, "--kind", "amazon"], deps),
    ).rejects.toThrow("Invalid arguments");
    await expect(
      runImportDocsCommand([path.join(dir, "Downloads")], deps),
    ).rejects.toThrow("No documents to import");
  });

  test("stops with the server's reason when it refuses a request", async () => {
    const dir = await vault({ "Venmo/a.csv": "a" });
    const { deps } = harness();
    await expect(
      runImportDocsCommand([dir], {
        ...deps,
        fetchFn: () =>
          Promise.resolve(
            Response.json(
              { error: { message: "Importing documents needs a database" } },
              { status: 412 },
            ),
          ),
      }),
    ).rejects.toThrow("(HTTP 412): Importing documents needs a database");
  });
});
