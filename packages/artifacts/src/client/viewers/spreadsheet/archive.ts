import { workbookUnreadable } from "#shared/workbook-archive.ts";

export function parseWorkbookXml(source: string): Element {
  if (/<!(?:DOCTYPE|ENTITY)/iu.test(source)) workbookUnreadable();
  const document = new DOMParser().parseFromString(source, "application/xml");
  if (document.getElementsByTagNameNS("*", "parsererror").length > 0)
    workbookUnreadable();
  return document.documentElement;
}
