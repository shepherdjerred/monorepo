import { z } from "zod";
import { parseTagAttributes, type SeoIssue } from "./html.ts";

const RecordSchema = z.record(z.string(), z.unknown());

export type JsonLdParseResult = {
  readonly count: number;
  readonly types: string[];
  readonly imageUrls: string[];
};

const REQUIRED_FIELDS_BY_TYPE: Readonly<Record<string, readonly string[]>> = {
  WebSite: ["name", "url"],
  Article: ["headline", "datePublished", "author"],
  BlogPosting: ["headline", "datePublished", "author"],
  SoftwareApplication: ["name", "applicationCategory"],
  FAQPage: ["mainEntity"],
  BreadcrumbList: ["itemListElement"],
};

function asRecord(value: unknown): Record<string, unknown> | null {
  const parsed = RecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function hasSchemaOrgContext(context: unknown): boolean {
  if (typeof context === "string") {
    return /schema\.org/iu.test(context);
  }
  if (Array.isArray(context)) {
    return context.some((item) => hasSchemaOrgContext(item));
  }
  const obj = asRecord(context);
  return (
    obj !== null && Object.values(obj).some((val) => hasSchemaOrgContext(val))
  );
}

function extractNodeTypes(node: Record<string, unknown>): string[] {
  const raw = node["@type"];
  if (typeof raw === "string" && raw.trim().length > 0) {
    return [raw.trim()];
  }
  if (Array.isArray(raw)) {
    const types: string[] = [];
    for (const item of raw) {
      if (typeof item === "string" && item.trim().length > 0) {
        types.push(item.trim());
      }
    }
    return types;
  }
  return [];
}

function isNonEmptyFieldValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (typeof value === "object") {
    return Object.keys(value).length > 0;
  }
  return true;
}

function extractImageValueUrls(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      out.add(trimmed);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      extractImageValueUrls(item, out);
    }
    return;
  }
  const rec = asRecord(value);
  if (rec === null) {
    return;
  }
  const urlField = rec["url"] ?? rec["contentUrl"];
  if (typeof urlField === "string" && urlField.trim().length > 0) {
    out.add(urlField.trim());
  }
}

function collectReferencedImages(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectReferencedImages(item, out);
    }
    return;
  }
  const rec = asRecord(value);
  if (rec === null) {
    return;
  }
  for (const [key, nested] of Object.entries(rec)) {
    if (key === "image" || key === "logo") {
      extractImageValueUrls(nested, out);
    }
    collectReferencedImages(nested, out);
  }
}

function validateNodeFields(params: {
  node: Record<string, unknown>;
  blockIndex: number;
  pageUrl: string;
  issues: SeoIssue[];
  discoveredTypes: Set<string>;
}): boolean {
  const types = extractNodeTypes(params.node);
  if (types.length === 0) {
    return false;
  }

  for (const schemaType of types) {
    params.discoveredTypes.add(schemaType);
    const requiredFields = REQUIRED_FIELDS_BY_TYPE[schemaType];
    if (requiredFields === undefined) {
      continue;
    }
    const missing = requiredFields.filter(
      (field) => !isNonEmptyFieldValue(params.node[field]),
    );
    if (missing.length > 0) {
      params.issues.push({
        severity: "warning",
        code: "json-ld-missing-field",
        message: `JSON-LD #${String(params.blockIndex)} (${schemaType}) is missing recommended field(s): ${missing.join(", ")}`,
        url: params.pageUrl,
      });
    }
  }
  return true;
}

function validateJsonLdObject(params: {
  root: Record<string, unknown>;
  blockIndex: number;
  pageUrl: string;
  issues: SeoIssue[];
  discoveredTypes: Set<string>;
  imageUrls: Set<string>;
}): void {
  if (!hasSchemaOrgContext(params.root["@context"])) {
    params.issues.push({
      severity: "warning",
      code: "json-ld-missing-context",
      message: `JSON-LD #${String(params.blockIndex)} is missing a schema.org @context`,
      url: params.pageUrl,
    });
  }

  collectReferencedImages(params.root, params.imageUrls);

  const graph = params.root["@graph"];
  if (Array.isArray(graph)) {
    let validGraphNodes = 0;
    for (const entry of graph) {
      const node = asRecord(entry);
      if (
        node !== null &&
        validateNodeFields({
          node,
          blockIndex: params.blockIndex,
          pageUrl: params.pageUrl,
          issues: params.issues,
          discoveredTypes: params.discoveredTypes,
        })
      ) {
        validGraphNodes += 1;
      }
    }
    if (validGraphNodes === 0) {
      params.issues.push({
        severity: "warning",
        code: "json-ld-missing-type",
        message: `JSON-LD #${String(params.blockIndex)} has an empty or untyped @graph`,
        url: params.pageUrl,
      });
    }
    return;
  }

  const hasRootType = validateNodeFields({
    node: params.root,
    blockIndex: params.blockIndex,
    pageUrl: params.pageUrl,
    issues: params.issues,
    discoveredTypes: params.discoveredTypes,
  });
  if (!hasRootType) {
    params.issues.push({
      severity: "warning",
      code: "json-ld-missing-type",
      message: `JSON-LD #${String(params.blockIndex)} is missing @type (or @graph)`,
      url: params.pageUrl,
    });
  }
}

/** Parse and validate all `<script type="application/ld+json">` blocks in a page. */
export function parseAndValidateJsonLd(
  html: string,
  pageUrl: string,
  issues: SeoIssue[],
): JsonLdParseResult {
  let count = 0;
  const discoveredTypes = new Set<string>();
  const imageUrls = new Set<string>();

  for (const match of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/giu,
  )) {
    const attrs = parseTagAttributes(match[1] ?? "");
    const scriptType = (attrs["type"] ?? "")
      .toLowerCase()
      .split(";")[0]
      ?.trim();
    if (scriptType !== "application/ld+json") {
      continue;
    }
    count += 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse((match[2] ?? "").trim());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      issues.push({
        severity: "error",
        code: "invalid-json-ld",
        message: `Invalid JSON-LD script #${String(count)}: ${msg}`,
        url: pageUrl,
      });
      continue;
    }

    const roots = Array.isArray(parsed) ? parsed : [parsed];
    for (const candidate of roots) {
      const rootObj = asRecord(candidate);
      if (rootObj === null) {
        issues.push({
          severity: "warning",
          code: "json-ld-missing-type",
          message: `JSON-LD #${String(count)} top-level entry must be a JSON object`,
          url: pageUrl,
        });
        continue;
      }
      validateJsonLdObject({
        root: rootObj,
        blockIndex: count,
        pageUrl,
        issues,
        discoveredTypes,
        imageUrls,
      });
    }
  }

  return {
    count,
    types: [...discoveredTypes],
    imageUrls: [...imageUrls],
  };
}
