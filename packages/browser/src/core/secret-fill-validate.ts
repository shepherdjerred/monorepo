import type { ElementHandle } from "patchright-core";
import { z } from "zod";
import {
  SecretFillElementBaseFields,
  type SecretField,
} from "#contract/secret-fill-schemas.ts";
import { BrowserPolicyError } from "#security/policy.ts";
import { BrowserOperationError } from "./types.ts";

const CommonInspectFields = {
  ...SecretFillElementBaseFields,
  readOnly: z.boolean(),
  disabled: z.boolean(),
  contentEditable: z.boolean(),
  selectOptions: z.array(
    z.object({
      value: z.string(),
      text: z.string(),
    }),
  ),
};

const InspectedElementSchema = z.object({
  ...CommonInspectFields,
  formMethod: z.string(),
  formAction: z.string(),
  formSubmitActions: z.array(z.string()),
});
export type InspectedElement = z.infer<typeof InspectedElementSchema>;

export const CARD_OR_TOTP_FIELDS = new Set<SecretField>([
  "number",
  "cvv",
  "expiry_month",
  "expiry_year_2",
  "expiry_year_4",
  "expiry_mmyy",
  "expiry_mmyyyy",
  "totp",
]);

const SEMANTIC_FIELD_RE =
  /card|cc|pan|cvv|cvc|csc|security|exp|month|year|otp|totp|2fa|code|pin|verif|token|auth/iu;

const MONTH_NAMES =
  "january february march april may june july august september october november december".split(
    " ",
  );

const RawBrowserInspectSchema = z.object({
  ...CommonInspectFields,
  baseUri: z.string(),
  hasForm: z.boolean(),
  rawMethod: z.string(),
  rawAction: z.string(),
  rawSubmitActions: z.array(z.string()),
});

function readBasicNodeProps(node: unknown): unknown {
  if (node === null || typeof node !== "object") return {};
  const fn: unknown = Reflect.get(node, "getAttribute");
  const getAttr = (k: string): string => {
    if (typeof fn !== "function") return "";
    const v: unknown = Reflect.apply(fn, node, [k]);
    return typeof v === "string" ? v : "";
  };
  const tag = String(Reflect.get(node, "tagName") ?? "").toLowerCase();
  const doc: unknown = Reflect.get(node, "ownerDocument");
  return {
    tagName: tag,
    inputType:
      tag === "input"
        ? String(Reflect.get(node, "type") ?? "text").toLowerCase()
        : "",
    autocomplete: getAttr("autocomplete").toLowerCase(),
    name: getAttr("name"),
    id: String(Reflect.get(node, "id") ?? ""),
    ariaLabel: getAttr("aria-label"),
    placeholder: getAttr("placeholder"),
    inputMode: getAttr("inputmode").toLowerCase(),
    readOnly: Boolean(Reflect.get(node, "readOnly")),
    disabled: Boolean(Reflect.get(node, "disabled")),
    contentEditable: Boolean(Reflect.get(node, "isContentEditable")),
    baseUri:
      doc !== null && typeof doc === "object"
        ? String(Reflect.get(doc, "baseURI") ?? "")
        : "",
  };
}

function readFormBasics(node: unknown): unknown {
  if (node === null || typeof node !== "object") {
    return { hasForm: false, rawMethod: "", rawAction: "" };
  }
  const form: unknown = Reflect.get(node, "form");
  if (form === null || typeof form !== "object") {
    return { hasForm: false, rawMethod: "", rawAction: "" };
  }
  const getAttr: unknown = Reflect.get(form, "getAttribute");
  if (typeof getAttr !== "function") {
    return { hasForm: true, rawMethod: "", rawAction: "" };
  }
  return {
    hasForm: true,
    rawMethod: String(Reflect.apply(getAttr, form, ["method"]) ?? ""),
    rawAction: String(Reflect.apply(getAttr, form, ["action"]) ?? ""),
  };
}

function readFormSubmitActions(node: unknown): unknown {
  if (node === null || typeof node !== "object") return [];
  const form: unknown = Reflect.get(node, "form");
  if (form === null || typeof form !== "object") return [];
  const qsa: unknown = Reflect.get(form, "querySelectorAll");
  if (typeof qsa !== "function") return [];
  const btns: unknown = Reflect.apply(qsa, form, ["[formaction]"]);
  if (btns === null || typeof btns !== "object") return [];
  const out: string[] = [];
  const len = Number(Reflect.get(btns, "length") ?? 0);
  for (let i = 0; i < len; i += 1) {
    const b: unknown = Reflect.get(btns, i);
    if (b === null || typeof b !== "object") continue;
    const bg: unknown = Reflect.get(b, "getAttribute");
    if (typeof bg !== "function") continue;
    const fa = String(Reflect.apply(bg, b, ["formaction"]) ?? "").trim();
    if (fa.length > 0) out.push(fa);
  }
  return out;
}

function readSelectOptions(node: unknown): unknown {
  if (node === null || typeof node !== "object") return [];
  const opts: unknown = Reflect.get(node, "options");
  if (opts === null || typeof opts !== "object") return [];
  const out: { value: string; text: string }[] = [];
  const len = Number(Reflect.get(opts, "length") ?? 0);
  for (let i = 0; i < len; i += 1) {
    const opt: unknown = Reflect.get(opts, i);
    if (opt !== null && typeof opt === "object") {
      out.push({
        value: String(Reflect.get(opt, "value") ?? ""),
        text: String(Reflect.get(opt, "textContent") ?? "").trim(),
      });
    }
  }
  return out;
}

function resolveMaybeRelativeUrl(raw: string, baseUri: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  try {
    return new URL(trimmed, baseUri).href;
  } catch {
    return trimmed;
  }
}

export function isAllowedTransportUrl(
  rawUrl: string,
  allowInsecureLocalhost: boolean,
): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    return (
      allowInsecureLocalhost &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

function assertFormTransportSafe(
  el: InspectedElement,
  allowInsecureLocalhost: boolean,
): void {
  if (el.formMethod === "get") {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      "Secret fill refuses GET forms to prevent credential reflection in URLs",
    );
  }
  for (const actionUrl of [el.formAction, ...el.formSubmitActions]) {
    if (
      actionUrl !== "" &&
      !isAllowedTransportUrl(actionUrl, allowInsecureLocalhost)
    ) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        "Secret fill refuses forms submitting to non-https targets",
      );
    }
  }
}

function assertFieldSpecificSemantics(
  field: SecretField,
  el: InspectedElement,
): void {
  if (field === "password") {
    if (el.tagName !== "input" || el.inputType !== "password") {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        'Field "password" may only fill an <input type="password"> element',
      );
    }
    return;
  }
  if (!CARD_OR_TOTP_FIELDS.has(field) || el.tagName !== "input") return;

  const hasNumericOrMasked =
    el.inputType === "password" ||
    el.inputType === "tel" ||
    el.inputType === "number" ||
    el.inputMode === "numeric";
  const hints = `${el.autocomplete} ${el.name} ${el.id} ${el.ariaLabel} ${el.placeholder}`;
  if (!hasNumericOrMasked && !SEMANTIC_FIELD_RE.test(hints)) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Target input lacks card/OTP semantic attributes for field "${field}"`,
    );
  }
}

export function assertElementSemantics(options: {
  readonly field: SecretField;
  readonly element: InspectedElement;
  readonly topUrl: string;
  readonly frameUrl: string;
  readonly allowInsecureLocalhost: boolean;
}): void {
  const {
    field,
    element: el,
    topUrl,
    frameUrl,
    allowInsecureLocalhost,
  } = options;
  if (
    !isAllowedTransportUrl(topUrl, allowInsecureLocalhost) ||
    !isAllowedTransportUrl(frameUrl, allowInsecureLocalhost)
  ) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      "Secret fill requires https:// top-level and frame URLs",
    );
  }
  if (el.readOnly || el.disabled) {
    throw new BrowserOperationError({
      code: "element_not_editable",
      status: 400,
      message: "Target element is read-only or disabled",
      dispatched: false,
    });
  }
  if (el.contentEditable || el.tagName === "textarea") {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      "Secret fill refuses textarea and contenteditable elements",
    );
  }
  if (el.tagName !== "input" && el.tagName !== "select") {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Secret fill only targets <input> or <select> elements (got <${el.tagName}>)`,
    );
  }
  if (el.tagName === "input" && el.inputType === "search") {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      "Secret fill refuses search inputs",
    );
  }
  assertFormTransportSafe(el, allowInsecureLocalhost);
  assertFieldSpecificSemantics(field, el);
}

type InspectableElementHandle = {
  evaluate: (
    fn: (node: unknown) => unknown,
    arg?: unknown,
    opts?: unknown,
    isolated?: boolean,
  ) => Promise<unknown>;
};

export async function inspectElementIsolated(
  handle: ElementHandle | InspectableElementHandle,
): Promise<InspectedElement> {
  const [basics, formBasics, rawSubmitActions, selectOptions]: [
    unknown,
    unknown,
    unknown,
    unknown,
  ] = await Promise.all([
    handle.evaluate(readBasicNodeProps, undefined, undefined, true),
    handle.evaluate(readFormBasics, undefined, undefined, true),
    handle.evaluate(readFormSubmitActions, undefined, undefined, true),
    handle.evaluate(readSelectOptions, undefined, undefined, true),
  ]);
  const merged = RawBrowserInspectSchema.parse({
    ...(basics !== null && typeof basics === "object" ? basics : {}),
    ...(formBasics !== null && typeof formBasics === "object"
      ? formBasics
      : {}),
    rawSubmitActions,
    selectOptions,
  });
  const method = merged.rawMethod.trim().toLowerCase();
  return {
    tagName: merged.tagName,
    inputType: merged.inputType,
    autocomplete: merged.autocomplete,
    name: merged.name,
    id: merged.id,
    ariaLabel: merged.ariaLabel,
    placeholder: merged.placeholder,
    inputMode: merged.inputMode,
    readOnly: merged.readOnly,
    disabled: merged.disabled,
    contentEditable: merged.contentEditable,
    formMethod: method.length > 0 ? method : merged.hasForm ? "post" : "",
    formAction: resolveMaybeRelativeUrl(merged.rawAction, merged.baseUri),
    formSubmitActions: merged.rawSubmitActions.map((u) =>
      resolveMaybeRelativeUrl(u, merged.baseUri),
    ),
    selectOptions: merged.selectOptions,
  };
}

function matchMonthOption(
  target: string,
  options: readonly { readonly value: string; readonly text: string }[],
): string | null {
  const num = Number.parseInt(target, 10);
  if (!Number.isInteger(num) || num < 1 || num > 12) return null;
  const padded = String(num).padStart(2, "0");
  const monthName = MONTH_NAMES[num - 1] ?? "";
  const monthShort = monthName.slice(0, 3);
  const match = options.find((opt) => {
    const v = opt.value.trim().toLowerCase();
    const t = opt.text.trim().toLowerCase();
    return (
      v === String(num) ||
      v === padded ||
      t === String(num) ||
      t === padded ||
      t.includes(monthName) ||
      t.startsWith(monthShort)
    );
  });
  return match?.value ?? null;
}

function matchYearOption(
  target: string,
  options: readonly { readonly value: string; readonly text: string }[],
): string | null {
  const digits = target.replaceAll(/\D/gu, "");
  const y2 = digits.slice(-2);
  const y4 = digits.length === 2 ? `20${digits}` : digits;
  const match = options.find((opt) => {
    const v = opt.value.trim();
    const t = opt.text.trim();
    return v === y4 || v === y2 || t === y4 || t === y2;
  });
  return match?.value ?? null;
}

export function matchSelectOption(
  field: SecretField,
  rawValue: string,
  options: readonly { readonly value: string; readonly text: string }[],
): string | null {
  const target = rawValue.trim().toLowerCase();
  const exact = options.find(
    (opt) =>
      opt.value.trim().toLowerCase() === target ||
      opt.text.trim().toLowerCase() === target,
  );
  if (exact !== undefined) return exact.value;
  if (field === "expiry_month") return matchMonthOption(target, options);
  if (field === "expiry_year_2" || field === "expiry_year_4") {
    return matchYearOption(target, options);
  }
  const partial = options.find((opt) =>
    opt.text.trim().toLowerCase().startsWith(target),
  );
  return partial?.value ?? null;
}
