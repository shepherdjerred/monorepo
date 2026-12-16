/**
 * What the audit reads from a rendered console page, and the checks it
 * applies. `measure` runs against the console's own document in the browser;
 * `layoutFailures` is plain data in, readable failures out.
 */

/** The look every console shares (console-ui tokens). */
export const EXPECTED = {
  headingSize: "15px",
  bodySize: "13px",
  bodyFamily: "Inter",
  tableHead: 30,
  tableRow: 36,
  groupRow: 32,
  sidebar: 212,
} as const;

/** Widths at or below this show the phone bar instead of the sidebar. */
const SIDEBAR_BREAKPOINT = 900;

export type HeadingMeasure = {
  readonly text: string;
  readonly inHeaderBar: boolean;
  readonly fontSize: string;
};

/**
 * A body row: a `ui-table-group` heading row, a `ui-table-empty` state row,
 * a row with a `data-wrap` cell (allowed to grow), or a plain row.
 */
export type RowKind = "group" | "empty" | "wrap" | "row";

export type TableMeasure = {
  readonly name: string;
  readonly uiTable: boolean;
  /** `data-stack` on a phone: label/value lines instead of rows. */
  readonly stacked: boolean;
  readonly headHeights: readonly number[];
  readonly rows: readonly { readonly height: number; readonly kind: RowKind }[];
};

/**
 * A full-bleed canvas page (`data-page-type="workspace"` on its root, as
 * Artifacts' board and focused artifact): it keeps one 15px h1, but has no
 * header bar to hold it and no sidebar.
 */
export const WORKSPACE_SELECTOR = '[data-page-type="workspace"]';

export type PageMeasure = {
  readonly workspace: boolean;
  readonly headings: readonly HeadingMeasure[];
  readonly bodyFamily: string;
  readonly bodySize: string;
  readonly tables: readonly TableMeasure[];
  /** Rendered `.ui-side` widths. */
  readonly sidebars: readonly number[];
  readonly scrollWidth: number;
  readonly clientWidth: number;
};

/**
 * Rendered artifact or user content (console-ui's `data-user-content`) is
 * not console chrome: its headings and tables are the author's, so the
 * layout checks skip them. axe still audits the whole page.
 */
export const USER_CONTENT_SELECTOR = "[data-user-content]";

/**
 * uPlot renders its interactive series legend as `<table class="u-legend">`
 * inside `.uplot`; that is chart widget chrome rather than a data table.
 */
export const CHART_LEGEND_SELECTOR = ".uplot table, table.u-legend";

/** The elements that belong to the console itself, not to user content. */
export function chromeOnly<
  T extends { readonly closest: (selector: string) => unknown },
>(elements: Iterable<T>): T[] {
  return [...elements].filter(
    (element) => element.closest(USER_CONTENT_SELECTOR) === null,
  );
}

/** Data tables that belong to console chrome, excluding uPlot chart legends. */
export function chromeTables<
  T extends { readonly closest: (selector: string) => unknown },
>(elements: Iterable<T>): T[] {
  return chromeOnly(elements).filter(
    (element) => element.closest(CHART_LEGEND_SELECTOR) === null,
  );
}

function rendered(element: Element): boolean {
  return element.getClientRects().length > 0;
}

function height(element: Element): number {
  return Math.round(element.getBoundingClientRect().height);
}

function rowKind(row: Element): RowKind {
  if (row.classList.contains("ui-table-group")) return "group";
  if (row.classList.contains("ui-table-empty")) return "empty";
  return row.querySelector(":scope > [data-wrap]") === null ? "row" : "wrap";
}

function tableName(table: HTMLTableElement, index: number): string {
  const label =
    table.getAttribute("aria-label") ??
    table.caption?.textContent ??
    table.querySelector("th")?.textContent ??
    "";
  const name = label.trim().replaceAll(/\s+/gu, " ").slice(0, 40);
  return name === "" ? `table ${String(index + 1)}` : `"${name}"`;
}

/** Reads the checked properties from a console's rendered document. */
export function measure(document: Document): PageMeasure {
  const view = document.defaultView;
  if (view === null) throw new Error("the console document has no window");
  const body = view.getComputedStyle(document.body);
  const tables = chromeTables(document.querySelectorAll("table"))
    .filter((table) => rendered(table))
    .map((table, index) => ({
      name: tableName(table, index),
      uiTable: table.classList.contains("ui-table"),
      stacked:
        Object.hasOwn(table.dataset, "stack") &&
        view.getComputedStyle(table).display === "block",
      headHeights: [...table.querySelectorAll(":scope > thead > tr > th")]
        .filter((cell) => rendered(cell))
        .map((cell) => height(cell)),
      rows: [...table.querySelectorAll(":scope > tbody > tr")]
        .filter((row) => rendered(row))
        .map((row) => ({ height: height(row), kind: rowKind(row) })),
    }));
  return {
    headings: chromeOnly(document.querySelectorAll("h1")).map((heading) => ({
      text: heading.textContent.trim().slice(0, 60),
      inHeaderBar: heading.closest(".ui-header") !== null,
      fontSize: view.getComputedStyle(heading).fontSize,
    })),
    workspace: document.querySelector(WORKSPACE_SELECTOR) !== null,
    bodyFamily: body.fontFamily,
    bodySize: body.fontSize,
    tables,
    sidebars: [...document.querySelectorAll(".ui-side")]
      .filter((side) => rendered(side))
      .map((side) => Math.round(side.getBoundingClientRect().width)),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  };
}

/** The first family in a computed `font-family` list, unquoted. */
export function firstFamily(fontFamily: string): string {
  return (fontFamily.split(",")[0] ?? "")
    .trim()
    .replaceAll(/^["']|["']$/gu, "");
}

function headingFailures(
  headings: readonly HeadingMeasure[],
  workspace: boolean,
): string[] {
  if (headings.length !== 1) {
    const texts = headings.map((heading) => `"${heading.text}"`).join(", ");
    return [
      `expected exactly one h1, found ${String(headings.length)}${texts === "" ? "" : `: ${texts}`}`,
    ];
  }
  const [heading] = headings;
  if (heading === undefined) return [];
  const failures: string[] = [];
  if (!workspace && !heading.inHeaderBar) {
    failures.push(`h1 "${heading.text}" is not inside the header bar`);
  }
  if (heading.fontSize !== EXPECTED.headingSize) {
    failures.push(
      `h1 "${heading.text}" is ${heading.fontSize}, not ${EXPECTED.headingSize}`,
    );
  }
  return failures;
}

/** Whether a body row has its designed height. */
function rowFits(row: TableMeasure["rows"][number]): boolean {
  switch (row.kind) {
    case "group":
      return row.height === EXPECTED.groupRow;
    case "empty":
      return true;
    case "wrap":
      return row.height >= EXPECTED.tableRow;
    case "row":
      return row.height === EXPECTED.tableRow;
  }
}

function rowFailures(table: TableMeasure): string[] {
  const failures: string[] = [];
  for (const kind of ["row", "wrap", "group"] as const) {
    const rows = table.rows.filter((row) => row.kind === kind);
    const misfits = rows.filter((row) => !rowFits(row));
    if (misfits.length === 0) continue;
    const heights = [...new Set(misfits.map((row) => row.height))].join("/");
    const expected =
      kind === "group"
        ? `${String(EXPECTED.groupRow)}px`
        : `${kind === "wrap" ? "at least " : ""}${String(EXPECTED.tableRow)}px`;
    const noun = kind === "group" ? "group rows" : "rows";
    failures.push(
      `${table.name} has ${String(misfits.length)} of ${String(rows.length)} ${noun} at ${heights}px, not ${expected}`,
    );
  }
  return failures;
}

function tableFailures(table: TableMeasure): string[] {
  const failures: string[] = [];
  if (!table.uiTable) failures.push(`${table.name} is not a ui-table`);
  // A stacked phone table has no header row or row heights to keep.
  if (table.stacked) return failures;
  const heads = table.headHeights.filter((h) => h !== EXPECTED.tableHead);
  if (heads.length > 0) {
    failures.push(
      `${table.name} head is ${[...new Set(heads)].join("/")}px, not ${String(EXPECTED.tableHead)}px`,
    );
  }
  failures.push(...rowFailures(table));
  return failures;
}

/** Every layout check the page fails at this width, as readable lines. */
export function layoutFailures(page: PageMeasure, width: number): string[] {
  const failures = headingFailures(page.headings, page.workspace);
  const family = firstFamily(page.bodyFamily);
  if (
    family !== EXPECTED.bodyFamily &&
    !family.startsWith(`${EXPECTED.bodyFamily} `)
  ) {
    failures.push(
      `body font is ${page.bodyFamily}, not ${EXPECTED.bodyFamily}`,
    );
  }
  if (page.bodySize !== EXPECTED.bodySize) {
    failures.push(`body text is ${page.bodySize}, not ${EXPECTED.bodySize}`);
  }
  failures.push(...page.tables.flatMap((table) => tableFailures(table)));
  if (!page.workspace && width > SIDEBAR_BREAKPOINT) {
    const sidebar = page.sidebars[0];
    if (sidebar === undefined || page.sidebars.length !== 1) {
      failures.push(
        `expected one sidebar, found ${String(page.sidebars.length)}`,
      );
    } else if (sidebar !== EXPECTED.sidebar) {
      failures.push(
        `sidebar is ${String(sidebar)}px, not ${String(EXPECTED.sidebar)}px`,
      );
    }
  }
  if (page.scrollWidth > page.clientWidth) {
    failures.push(
      `page scrolls sideways: ${String(page.scrollWidth)}px content in ${String(page.clientWidth)}px`,
    );
  }
  return failures;
}
