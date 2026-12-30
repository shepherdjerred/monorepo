import { describe, expect, test } from "vitest";
import { parseAudiStatement } from "./audi.ts";
import type { PdfLine } from "../pdf/extract.ts";

// These statements render through Type3 fonts, so pdfjs emits roughly one
// glyph at a time and every line arrives peppered with spaces. The fixture
// keeps that spacing: it is the thing the parser exists to survive.
function lines(...texts: string[]): PdfLine[] {
  return texts.map((text, i) => ({
    page: 1,
    y: 700 - i * 12,
    text,
    cells: [],
  }));
}

const STATEMENT = lines(
  "A cc ou n t S ta t em e n t",
  "Ac c ou n t Nu m be r : 0 0 0 01 2 3 4 5 6",
  "Pa ym en t Re c e iv e d 0 8 /0 1 /2 0 2 5 $ 1, 2 5 0. 5 0",
  "Pri nc i pa l $ 7 5 0. 3 0",
  "In te r e st $ 5 0 0. 2 0",
  "Cu rr e n t Ba la n c e* * * $ 2 5, 0 0 0. 0 0",
  "2 02 5 YT D Pr in ci p al $ 5, 0 0 0. 0 0",
  "2 02 5 YT D In t e re s t $ 3, 0 0 0. 0 0",
);

describe("parseAudiStatement", () => {
  test("reads a payment through glyph-level spacing", () => {
    expect(parseAudiStatement(STATEMENT, "Document.pdf")).toEqual({
      loanId: "0000123456",
      date: "2025-08-01",
      amount: 1250.5,
      principal: 750.3,
      interest: 500.2,
      balanceAfter: 25_000,
      origin: "stated",
    });
  });

  test("takes this period's principal, not the year-to-date figure", () => {
    // Both appear on the statement and YTD is the larger number, so an
    // unanchored match would overstate every split on the account.
    const split = parseAudiStatement(STATEMENT, "Document.pdf");

    expect(split?.principal).toBe(750.3);
    expect(split?.interest).toBe(500.2);
  });

  test("returns nothing for a statement issued before the first payment", () => {
    const noPayment = lines(
      "A cc ou n t S ta t em e n t",
      "Ac c ou n t Nu m be r : 0 0 0 01 2 3 4 5 6",
      "Tota l Am ount Due : $1 , 25 0. 50",
    );

    expect(parseAudiStatement(noPayment, "Document.pdf")).toBeUndefined();
  });

  test("refuses a payment whose split does not add up", () => {
    const wrong = lines(
      "Pa ym en t Re c e iv e d 0 8 /0 1 /2 0 2 5 $ 1, 2 5 0. 5 0",
      "Pri nc i pa l $ 7 5 0. 3 0",
      "In te r e st $ 1 0 0. 2 0",
    );

    expect(() => parseAudiStatement(wrong, "Document.pdf")).toThrow(
      /is not the 1250.50 paid/,
    );
  });

  test("refuses a payment with no breakdown at all", () => {
    const bare = lines(
      "Pa ym en t Re c e iv e d 0 8 /0 1 /2 0 2 5 $ 1, 2 5 0. 5 0",
    );

    expect(() => parseAudiStatement(bare, "Document.pdf")).toThrow(
      /no principal\/interest breakdown/,
    );
  });
});
