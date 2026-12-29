import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/spreadsheet.css";
import { mountBrowserNode } from "@shepherdjerred/console-ui/testing/browser.ts";
import { strToU8, zipSync } from "fflate";
import { act } from "react";
import { expect, test } from "vitest";
import { noop } from "#client/lib/noop.ts";
import type { AnchorAdapter } from "#client/viewers/types.ts";
import { workbookArchive } from "#shared/workbook-archive.ts";
import { parseWorkbookXml } from "./archive.ts";
import { parseCsv } from "#shared/spreadsheet-data.ts";
import { SheetGrid } from "./sheet-grid.tsx";
import { parseXlsx } from "./xlsx.ts";

const OFFICE_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function workbookBytes(): Uint8Array {
  return zipSync({
    "xl/workbook.xml": strToU8(
      `<workbook xmlns:r="${OFFICE_REL}"><sheets><sheet name="Costs" r:id="rId1"/><sheet name="Notes" r:id="rId2"/></sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships>
      <Relationship Id="rId1" Type="${OFFICE_REL}/worksheet" Target="/xl/worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${OFFICE_REL}/worksheet" Target="worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Type="${OFFICE_REL}/sharedStrings" Target="sharedStrings.xml"/>
    </Relationships>`),
    "xl/sharedStrings.xml": strToU8(
      "<sst><si><r><t>Week</t></r><r><t> one</t></r></si></sst>",
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="8"><c r="C8" t="n"><v>42</v></c><c r="D8"><f>NOW()</f><v/></c></row></sheetData></worksheet>',
    ),
    "xl/worksheets/sheet2.xml": strToU8(
      '<worksheet><sheetData><row r="3"><c r="B3" t="inlineStr"><is><t>&lt;img src="bad"&gt;</t></is></c></row></sheetData></worksheet>',
    ),
  });
}

test("reads sparse workbooks and stored values without evaluating formulas", () => {
  const [costs, notes] = parseXlsx(workbookBytes());
  expect(costs).toMatchObject({
    name: "Costs",
    columns: 4,
    rows: [
      { number: 1, cells: ["Week one"] },
      { number: 8, cells: [undefined, undefined, 42, null] },
    ],
  });
  expect(notes?.rows[0]?.cells[1]).toBe('<img src="bad">');
  expect(() =>
    parseWorkbookXml('<!DOCTYPE t [<!ENTITY x "not data">]><t>&x;</t>'),
  ).toThrow();
});

test("checks decompressed bytes even when the local ZIP header lies", () => {
  const zip = zipSync({
    "xl/workbook.xml": new Uint8Array(16 * 1024 * 1024 + 1),
  });
  new DataView(zip.buffer, zip.byteOffset, zip.byteLength).setUint32(
    22,
    1,
    true,
  );
  expect(() => workbookArchive(zip)).toThrow("exceeds the preview limits");
});

test("sorts CSV values in a fixed header and leaves cell anchors on the same source row", async () => {
  const [sheet] = parseCsv(
    strToU8('\u{FEFF}Name,Count\r\n"Round, one",100\r\nSecond,20'),
  );
  if (sheet === undefined) throw new Error("CSV did not have a sheet");
  const adapterRef: { current: AnchorAdapter | null } = { current: null };
  const unmount = await mountBrowserNode(
    <div style={{ height: 230, display: "flex" }}>
      <SheetGrid
        sheet={sheet}
        path="counts.csv"
        review={null}
        target={null}
        adapterRef={adapterRef}
        onReveal={noop}
        onViewChange={noop}
      />
    </div>,
  );
  try {
    const root = globalThis.document.querySelector(".ar-sheet-scroll");
    const sort = root?.querySelector<HTMLButtonElement>(
      "thead th:nth-child(3) > button",
    );
    if (sort === undefined || sort === null)
      throw new Error("Count sort button is missing");
    await expect
      .poll(
        () =>
          root?.querySelector<HTMLElement>("tbody [data-sheet-row]")?.dataset[
            "sheetRow"
          ],
      )
      .toBe("2");
    act(() => {
      sort.click();
    });
    expect(sort.parentElement?.getAttribute("aria-sort")).toBe("ascending");
    const first = root?.querySelector<HTMLElement>("tbody [data-sheet-row]");
    expect(first?.dataset["sheetRow"]).toBe("3");
    const rect = first
      ?.querySelector('[data-sheet-column="1"]')
      ?.getBoundingClientRect();
    if (rect === undefined) throw new Error("The first sorted cell is missing");
    const anchor = adapterRef.current?.toAnchor({
      x: rect.left + 10,
      y: rect.top + 10,
    });
    expect(anchor).toEqual({
      type: "cell",
      path: "counts.csv",
      sheet: "Sheet 1",
      row: 3,
      column: 1,
    });
    if (anchor === undefined || anchor === null)
      throw new Error("Cell anchor did not resolve");
    expect(adapterRef.current?.toClient(anchor)).not.toBeNull();
  } finally {
    await unmount();
  }
});

test("reveals a cell outside the initial virtualized grid on mount", async () => {
  const adapterRef: { current: AnchorAdapter | null } = { current: null };
  const target = {
    type: "cell",
    path: "counts.csv",
    sheet: "Counts",
    row: 70,
    column: 6,
  } as const;
  const grid = (
    <div style={{ height: 230, width: 320, display: "flex" }}>
      <SheetGrid
        sheet={{
          name: target.sheet,
          columns: 8,
          rows: Array.from({ length: 100 }, (_, index) => ({
            number: index + 1,
            cells: [],
          })),
        }}
        path={target.path}
        review={null}
        target={target}
        adapterRef={adapterRef}
        onReveal={noop}
        onViewChange={noop}
      />
    </div>
  );
  let unmount: (() => Promise<void>) | undefined;
  await act(async () => {
    unmount = await mountBrowserNode(grid);
  });
  try {
    await expect
      .poll(async () => {
        await act(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  resolve();
                });
              });
            }),
        );
        return adapterRef.current?.toClient(target) ?? null;
      })
      .not.toBeNull();
  } finally {
    await unmount?.();
  }
});
