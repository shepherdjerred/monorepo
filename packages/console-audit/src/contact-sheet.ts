/**
 * The cross-app contact sheet: the same three views (list, detail, phone) of
 * every console, light and dark, on one page beside each view's audit result.
 * The browser tests save the screenshots and results; this writes the page.
 */
import path from "node:path";
import { z } from "zod";
import {
  SHEET_FOLDER,
  VIEW_NAMES,
  resultPath,
  screenshotName,
  type AuditTarget,
} from "./views.ts";

/** One audited page: what failed, as readable lines. */
const ViewResultSchema = z.object({
  console: z.string(),
  view: z.enum(["list", "detail"]),
  theme: z.enum(["light", "dark"]),
  width: z.number(),
  failures: z.array(z.string()),
});
type ViewResult = z.infer<typeof ViewResultSchema>;

const COLUMNS = [
  { label: "List", view: "list", width: 1280 },
  { label: "Detail", view: "detail", width: 1280 },
  { label: "Phone", view: "list", width: 375 },
] as const;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

type Cell = {
  readonly image: string | null;
  readonly result: ViewResult | null;
};

function verdictHtml(failures: readonly string[]): string {
  return failures.length === 0
    ? `<p class="verdict">Passes every check</p>`
    : `<ul class="verdict fail">${failures
        .map((failure) => `<li>${escapeHtml(failure)}</li>`)
        .join("")}</ul>`;
}

function cellHtml(label: string, cell: Cell): string {
  const image =
    cell.image === null
      ? `<div class="missing">No screenshot</div>`
      : `<a href="${escapeHtml(cell.image)}"><img src="${escapeHtml(cell.image)}" alt="${escapeHtml(label)}" loading="lazy"></a>`;
  const verdict =
    cell.result === null
      ? `<p class="verdict">Not audited</p>`
      : verdictHtml(cell.result.failures);
  return `<figure><figcaption>${escapeHtml(label)}</figcaption>${image}${verdict}</figure>`;
}

export type SheetRow = {
  readonly target: AuditTarget;
  readonly cells: Readonly<Record<"light" | "dark", readonly Cell[]>>;
  /** Every audited view of the console, shown or not. */
  readonly results: readonly ViewResult[];
};

const AUDITED_WIDTHS = [1280, 375] as const;

function summaryHtml(rows: readonly SheetRow[]): string {
  const body = rows
    .map(({ target, results }) => {
      const failing = results.filter((result) => result.failures.length > 0);
      const names = failing
        .map(
          (result) =>
            `${result.view} ${result.theme} ${String(result.width)}px`,
        )
        .join(", ");
      const status =
        "error" in target
          ? "did not start"
          : `${String(results.length - failing.length)} of ${String(results.length)} pass`;
      return `<tr><th scope="row">${escapeHtml(target.name)}</th><td>${status}</td><td>${escapeHtml(names)}</td></tr>`;
    })
    .join("");
  return `<table class="summary"><caption>Audited views per console</caption><thead><tr><th scope="col">Console</th><th scope="col">Views</th><th scope="col">Failing</th></tr></thead><tbody>${body}</tbody></table>`;
}

export function contactSheetHtml(rows: readonly SheetRow[]): string {
  const sections = (["light", "dark"] as const).map((theme) => {
    const body = rows
      .map(({ target, cells }) => {
        const problem =
          "error" in target
            ? `<p class="verdict fail">Could not start: ${escapeHtml(target.error)}</p>`
            : "";
        const figures = COLUMNS.map((column, index) =>
          cellHtml(
            `${column.label} · ${String(column.width)}px`,
            cells[theme][index] ?? { image: null, result: null },
          ),
        ).join("");
        return `<section class="row"><h3>${escapeHtml(target.name)}</h3>${problem}<div class="views">${figures}</div></section>`;
      })
      .join("");
    return `<h2>${theme === "light" ? "Light" : "Dark"}</h2>${body}`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Console contact sheet</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; padding: 16px; background: Canvas; color: CanvasText; font: 13px/1.45 system-ui, sans-serif; }
h1 { font-size: 18px; margin: 0 0 4px; }
h2 { font-size: 15px; margin: 24px 0 8px; }
h3 { font-size: 13px; margin: 0 0 6px; }
.lede { color: GrayText; margin: 0 0 12px; max-width: 70ch; }
.summary { border-collapse: collapse; margin: 0 0 8px; }
.summary caption { text-align: left; font-weight: 600; padding-bottom: 4px; }
.summary :is(th, td) { text-align: left; padding: 2px 16px 2px 0; vertical-align: top; }
.row { border-top: 1px solid GrayText; padding: 12px 0; }
.views { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.32fr); gap: 12px; align-items: start; }
figure { margin: 0; min-width: 0; }
figcaption { color: GrayText; margin-bottom: 4px; }
img { display: block; width: 100%; height: auto; border: 1px solid GrayText; }
.missing { border: 1px dashed GrayText; padding: 24px; color: GrayText; }
.verdict { margin: 4px 0 0; padding: 0; list-style: none; }
.fail { font-weight: 600; }
.fail li::before { content: "Fails: "; }
@media (width <= 700px) { .views { grid-template-columns: minmax(0, 1fr); } }
</style>
</head>
<body>
<h1>Console contact sheet</h1>
<p class="lede">The same three views of every console, each built client served with its fixture data: the list and a detail page at 1280px, and the list at 375px. Under each view are the checks it failed: one 15px h1 in the header bar, Inter 13px body text, ui-table tables with 30px heads, 36px rows and 32px group rows, a 228px sidebar, no horizontal overflow and no serious axe violations.</p>
${summaryHtml(rows)}
${sections.join("\n")}
</body>
</html>
`;
}

async function readResult(file: string): Promise<ViewResult | null> {
  const handle = Bun.file(file);
  return (await handle.exists())
    ? ViewResultSchema.parse(await handle.json())
    : null;
}

const THEMES = ["light", "dark"] as const;

async function sheetCells(
  output: string,
  id: string,
): Promise<Record<"light" | "dark", Cell[]>> {
  const sheet = path.join(output, SHEET_FOLDER);
  const cells: Record<"light" | "dark", Cell[]> = { light: [], dark: [] };
  for (const theme of THEMES) {
    for (const { view, width } of COLUMNS) {
      const shot = path.join(id, screenshotName(view, theme, width));
      const exists = await Bun.file(path.join(sheet, shot)).exists();
      cells[theme].push({
        image: exists ? shot : null,
        result: await readResult(
          resultPath({ output, id, view, theme, width }),
        ),
      });
    }
  }
  return cells;
}

async function allResults(output: string, id: string): Promise<ViewResult[]> {
  const locations = VIEW_NAMES.flatMap((view) =>
    THEMES.flatMap((theme) =>
      AUDITED_WIDTHS.map((width) => ({ output, id, view, theme, width })),
    ),
  );
  const results = await Promise.all(
    locations.map((at) => readResult(resultPath(at))),
  );
  return results.filter((result) => result !== null);
}

/** Writes `contact-sheet/index.html` and returns its path. */
export async function writeContactSheet(
  output: string,
  targets: readonly AuditTarget[],
): Promise<string> {
  const rows: SheetRow[] = [];
  for (const target of targets) {
    rows.push({
      target,
      cells: await sheetCells(output, target.id),
      results: await allResults(output, target.id),
    });
  }
  const file = path.join(output, SHEET_FOLDER, "index.html");
  await Bun.write(file, contactSheetHtml(rows));
  return file;
}
