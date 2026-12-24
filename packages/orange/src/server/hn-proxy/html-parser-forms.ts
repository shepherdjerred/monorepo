import { Parser } from "htmlparser2";

const HN_ORIGIN = "https://news.ycombinator.com";

type ParsedForm = {
  readonly action: string;
  readonly inputs: Map<string, string>;
};

export function parseHnRelativeUrl(rawHref: string | undefined): URL | null {
  if (rawHref === undefined || rawHref.trim().length === 0) {
    return null;
  }
  try {
    return new URL(rawHref.trim(), HN_ORIGIN);
  } catch {
    return null;
  }
}

function parseForms(html: string): ParsedForm[] {
  const forms: ParsedForm[] = [];
  let current: ParsedForm | null = null;
  const parser = new Parser(
    {
      onopentag(rawName, attrs) {
        const name = rawName.toLowerCase();
        if (name === "form") {
          current = {
            action: (attrs["action"] ?? "").trim(),
            inputs: new Map<string, string>(),
          };
          forms.push(current);
          return;
        }
        if (name === "input" && current !== null) {
          const inputName = attrs["name"];
          if (inputName !== undefined && inputName.length > 0) {
            current.inputs.set(inputName, attrs["value"] ?? "");
          }
        }
      },
      onclosetag(rawName) {
        if (rawName.toLowerCase() === "form") {
          current = null;
        }
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return forms;
}

function normalizeFormAction(rawAction: string): string {
  const trimmed = rawAction.trim();
  const parsed = parseHnRelativeUrl(trimmed);
  if (parsed === null) {
    return trimmed.replace(/^\/+/u, "");
  }
  return parsed.pathname.replace(/^\/+/u, "");
}

function findFormHmac(
  html: string,
  allowedActions: readonly string[],
  idField: string,
  expectedId: number,
): string | null {
  const expected = String(expectedId);
  for (const form of parseForms(html)) {
    if (!allowedActions.includes(normalizeFormAction(form.action))) continue;
    if (form.inputs.get(idField) !== expected) continue;
    const hmac = form.inputs.get("hmac");
    if (hmac !== undefined && hmac.length > 0) {
      return hmac;
    }
  }
  return null;
}

export function extractReplyHmac(
  html: string,
  parentId: number,
): string | null {
  return findFormHmac(html, ["comment"], "parent", parentId);
}

export function extractEditHmac(html: string, itemId: number): string | null {
  return findFormHmac(html, ["xedit", "edit"], "id", itemId);
}

export function extractDeleteHmac(html: string, itemId: number): string | null {
  return findFormHmac(html, ["xdelete"], "id", itemId);
}

export function extractSubmitFnid(
  html: string,
): { readonly fnid: string; readonly fnop: string } | null {
  for (const form of parseForms(html)) {
    const action = normalizeFormAction(form.action);
    if (action !== "r" && action !== "submit") continue;
    const fnid = form.inputs.get("fnid");
    const fnop = form.inputs.get("fnop");
    if (
      fnid !== undefined &&
      fnop !== undefined &&
      fnid.length > 0 &&
      fnop.length > 0
    ) {
      return { fnid, fnop };
    }
  }
  return null;
}
